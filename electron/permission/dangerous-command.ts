/**
 * 结构化危险命令匹配器（移植/改写自 ZCode 的 guarded 命令文法与规则集，Apache-2.0）。
 * 来源：ZCode `apps/zcode-cli/packages/core/src/tool/handlers/guarded/`
 * （options/git/find/cmd/windows-delete/wrappers），按 pi-desktop 的分类与策略做适配：
 * rm -f 视为危险、sudo/doas 始终提权、不区分 bash/cmd 方言（两遍词法都跑）。
 *
 * 与 policy.ts 的正则 denylist 互补：本模块按 shell 词法切出 invocation、解析有限选项
 * （arity 表，不猜未知选项），再匹配规则：
 * - rm：递归/强制/多目标/未加引号的 glob
 * - find -delete（有限表达式文法，不把 -exec 载荷当谓词）
 * - git reset --hard / clean -f / push --force / checkout|restore 树 / stash clear / worktree remove --force
 * - rsync --delete（非 dry-run）
 * - dd/mount/umount/mkfs* 等系统存储命令；shutdown/reboot/...；CMD rd/del/erase；robocopy /MIR
 * - sudo/doas 包装器（内层命中更具体的分类时优先，否则 privilege-escalation）
 *
 * 判定原则：有限文法 + 命中优先。解析不了的形态按「未命中」处理，交给白名单/审批兜底
 * （fail-closed 的职责在 isSafeBashCommand 与权限控制器，不在本模块）。
 */
import type { DangerousBashCategory } from './policy';

/** 命中结果：ruleId 供测试与日志定位，category 与 policy.ts 的分类一致 */
export interface DangerousCommandMatch {
  ruleId: string;
  category: DangerousBashCategory;
  reason: string;
}

interface CommandWord {
  /** 字面值（已去引号 / 去转义；展开符号保留原文） */
  value: string;
  /** 含变量/通配展开等无法静态确定的成分 */
  dynamic: boolean;
  /** 含未加引号的 glob（* ? [） */
  hasUnquotedGlob: boolean;
  start: number;
  end: number;
}

type OptionArity = 'flag' | 'value' | 'optional';
type OptionTable = Readonly<Record<string, OptionArity>>;

interface ParsedOptions {
  flags: string[];
  operands: CommandWord[];
  unsupported: boolean;
}

interface OptionScanPolicy {
  ordering: 'stop-at-operand' | 'interspersed';
  unknown: 'abort' | 'continue';
}

/** wrapper/前置参数在首个操作数停止，未知选项直接 abort（猜不出真实命令从哪开始） */
const WRAPPER_SCAN: OptionScanPolicy = { ordering: 'stop-at-operand', unknown: 'abort' };
/** 目标命令允许选项与操作数交错；未知选项只标记 unsupported，不吞掉后续词 */
const COMMAND_SCAN: OptionScanPolicy = { ordering: 'interspersed', unknown: 'continue' };

type RuleMatch = string | false | undefined;

const MAX_COMMAND_LENGTH = 10_000;

function optionTable(flags: string, values = '', optional = ''): OptionTable {
  return Object.fromEntries([
    ...flags
      .split(/\s+/)
      .filter(Boolean)
      .map((name) => [name, 'flag'] as const),
    ...values
      .split(/\s+/)
      .filter(Boolean)
      .map((name) => [name, 'value'] as const),
    ...optional
      .split(/\s+/)
      .filter(Boolean)
      .map((name) => [name, 'optional'] as const)
  ]);
}

function enabled(flags: string[], yes: string[], no: string[] = []): boolean {
  let result = false;
  for (const flag of flags) {
    if (yes.includes(flag)) result = true;
    if (no.includes(flag)) result = false;
  }
  return result;
}

/** 有限选项文法：先消耗已声明 arity 的参数值；未知选项不猜 arity。 */
function parseOptions(
  words: CommandWord[],
  table: OptionTable,
  policy: OptionScanPolicy
): ParsedOptions {
  const result: ParsedOptions = { flags: [], operands: [], unsupported: false };
  let ended = false;
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (!ended && !word.dynamic && word.value === '--') {
      ended = true;
      continue;
    }
    if (ended || word.dynamic || !word.value.startsWith('-') || word.value === '-') {
      result.operands.push(word);
      if (policy.ordering === 'stop-at-operand') {
        result.operands.push(...words.slice(i + 1));
        break;
      }
      continue;
    }
    const long = word.value.startsWith('--');
    const equals = word.value.indexOf('=');
    const names = long
      ? [equals < 0 ? word.value : word.value.slice(0, equals)]
      : Array.from(word.value.slice(1), (c) => `-${c}`);
    for (let n = 0; n < names.length; n++) {
      const name = names[n]!;
      const arity = table[name];
      const attached = long ? equals >= 0 : n < names.length - 1;
      // 未知选项不能把已识别的 -r/-f 一并丢弃：标记 unsupported 后继续扫描
      if (!arity || (arity === 'flag' && long && attached)) {
        result.unsupported = true;
        if (policy.unknown === 'abort') return result;
        continue;
      }
      result.flags.push(name);
      if (arity === 'value' && !attached) {
        if (!words[++i]) result.unsupported = true;
      }
      if (arity !== 'flag') break;
    }
  }
  return result;
}

/** 命中优先：有可靠命中就返回规则；否则遇未知选项为 unsupported，否则已支持未命中 */
function settleRule(rule: string | false, parsed: Pick<ParsedOptions, 'unsupported'>): RuleMatch {
  return rule || (parsed.unsupported ? undefined : false);
}

function commandBasename(word: CommandWord, windows: boolean): string | undefined {
  if (word.dynamic) return undefined;
  const name = word.value.split(windows ? /[\\/]/ : /\//).pop() ?? '';
  if (!name) return undefined;
  if (windows) return name.toLowerCase().replace(/\.exe$/, '');
  // Git Bash / WSL 下也可能带 .exe 后缀
  if (/\.exe$/i.test(name)) return name.slice(0, -4).toLowerCase();
  return name;
}

// ─── 词法分析 ───

interface LexedPass {
  invocations: CommandWord[][];
  unsupported: boolean;
}

/** POSIX shell 字面词法：引号/转义/注释/重定向/命令分隔符（不做展开） */
function lexPosixInvocations(source: string): LexedPass {
  const invocations: CommandWord[][] = [];
  let words: CommandWord[] = [];
  let value = '';
  let start = -1;
  let quote: "'" | '"' | '' = '';
  let dynamic = false;
  let hasUnquotedGlob = false;
  let skipTarget = false;
  let unsupported = false;

  const flushWord = (end: number) => {
    if (start < 0) return;
    if (!skipTarget) {
      words.push({ value, dynamic, hasUnquotedGlob, start, end });
    }
    skipTarget = false;
    value = '';
    start = -1;
    dynamic = false;
    hasUnquotedGlob = false;
  };
  const flushCommand = (end: number) => {
    flushWord(end);
    if (words.length) invocations.push(words);
    words = [];
  };
  const ensure = (index: number) => {
    if (start < 0) start = index;
  };

  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (quote === "'") {
      if (c === "'") quote = '';
      else value += c;
      continue;
    }
    if (quote === '"') {
      if (c === '"') {
        quote = '';
        continue;
      }
      if (c === '\\') {
        const next = source[i + 1];
        if (next === undefined) {
          unsupported = true;
          dynamic = true;
          value += c;
          continue;
        }
        if (next === '\n') {
          i++;
          continue;
        }
        if (['$', '`', '"', '\\'].includes(next)) {
          value += next;
          i++;
          continue;
        }
        value += c;
        continue;
      }
      if (c === '$' || c === '`') dynamic = true;
      value += c;
      continue;
    }
    if (c === '\\') {
      const next = source[i + 1];
      if (next === undefined) {
        unsupported = true;
        dynamic = true;
        ensure(i);
        value += c;
        continue;
      }
      if (next === '\n') {
        i++;
        continue;
      }
      ensure(i);
      value += next;
      i++;
      continue;
    }
    if (c === "'" || c === '"') {
      ensure(i);
      quote = c;
      continue;
    }
    // 注释：词首的 # 到行尾都不是命令
    if (c === '#' && start < 0) {
      flushCommand(i);
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      flushWord(i);
      continue;
    }
    if (c === '\n' || c === ';') {
      flushCommand(i);
      continue;
    }
    if (c === '&') {
      const next = source[i + 1];
      if (next === '&') {
        flushCommand(i);
        i++;
        continue;
      }
      if (next === '>') {
        // &> / &>> 重定向
        flushWord(i);
        i++;
        if (source[i + 1] === '>') i++;
        skipTarget = true;
        continue;
      }
      flushCommand(i);
      continue;
    }
    if (c === '|') {
      flushCommand(i);
      if (source[i + 1] === '|' || source[i + 1] === '&') i++;
      continue;
    }
    if (c === '(' || c === ')') {
      unsupported = true;
      flushCommand(i);
      continue;
    }
    if (c === '<' || c === '>') {
      // 2>file 的 fd 数字不是 argv
      if (start >= 0 && !skipTarget && /^\d+$/.test(value)) {
        value = '';
        start = -1;
        dynamic = false;
        hasUnquotedGlob = false;
      } else {
        flushWord(i);
      }
      if (c === '>' && source[i + 1] === '>') i++;
      if (source[i + 1] === '&') {
        i++;
        if (/[\d-]/.test(source[i + 1] ?? '')) {
          while (/[\d-]/.test(source[i + 1] ?? '')) i++;
        }
      } else if (source[i + 1] === '|' && c === '>') {
        i++;
      } else {
        skipTarget = true;
      }
      continue;
    }
    ensure(i);
    if (c === '$' || c === '`') dynamic = true;
    if (/[*?[{}~]/.test(c)) dynamic = true;
    if (/[*?[]/.test(c)) hasUnquotedGlob = true;
    value += c;
  }
  if (quote || (skipTarget && start < 0)) unsupported = true;
  flushCommand(source.length);
  return { invocations, unsupported };
}

const CMD_DELETE_BUILTIN = /^(?:rd|rmdir|del|erase)$/i;

/** CMD 的有限入口：双引号与 caret；单引号是普通字符。复杂块/变量展开不解释。 */
function analyzeCmdCommand(source: string): LexedPass {
  const commands: CommandWord[][] = [];
  let words: CommandWord[] = [];
  let value = '';
  let start = -1;
  let quote = false;
  let dynamic = false;
  let hasUnquotedGlob = false;
  let skipTarget = false;
  let unsupported = false;
  let invalidSegment = false;
  let blockDepth = 0;
  const flushWord = (end: number) => {
    if (start < 0) return;
    if (!skipTarget) words.push({ value, dynamic, hasUnquotedGlob, start, end });
    skipTarget = false;
    value = '';
    start = -1;
    dynamic = false;
    hasUnquotedGlob = false;
  };
  const flushCommand = (end: number) => {
    flushWord(end);
    if (
      !invalidSegment &&
      blockDepth === 0 &&
      words.length &&
      !/^(?:rem|::)$/i.test(words[0]!.value)
    ) {
      commands.push(words);
    }
    words = [];
    invalidSegment = blockDepth > 0;
  };
  const splitDeleteSwitch = (index: number) => {
    // CMD 内建删除允许 rd/s/q、target/s/q；caret 先被 CMD 去除，引用路径仍是完整词。
    if (!skipTarget && CMD_DELETE_BUILTIN.test(words[0]?.value ?? value)) {
      flushWord(index);
      start = index;
    }
  };
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (!quote && c === '^') {
      if (start < 0) start = i;
      const next = source[i + 1];
      if (next === undefined || /[\r\n]/.test(next)) {
        unsupported = true;
        invalidSegment = true;
      } else {
        if (next === '/') splitDeleteSwitch(i);
        value += source[++i];
      }
      continue;
    }
    if (c === '"') {
      if (start < 0) start = i;
      quote = !quote;
      continue;
    }
    if (!quote && /[ \t]/.test(c)) {
      flushWord(i);
      continue;
    }
    if (!quote && /[&|\r\n]/.test(c)) {
      flushCommand(i);
      if (source[i + 1] === c) i++;
      continue;
    }
    if (!quote && /[<>]/.test(c)) {
      // 2>&1 等 fd 重定向不是命令分隔符，也不是 argv
      if (start >= 0 && /^\d+$/.test(value)) {
        value = '';
        start = -1;
      }
      flushWord(i);
      if (source[i + 1] === c) i++;
      if (source[i + 1] === '&' && /[\d-]/.test(source[i + 2] ?? '')) {
        i += 2;
      } else {
        skipTarget = true;
      }
      continue;
    }
    if (!quote && /[()]/.test(c)) {
      unsupported = true;
      invalidSegment = true;
      blockDepth = c === '(' ? blockDepth + 1 : Math.max(0, blockDepth - 1);
    }
    if (!quote && c === '/') splitDeleteSwitch(i);
    if (start < 0) start = i;
    if (c === '%' || c === '!') dynamic = true;
    if (!quote && /[*?[]/.test(c)) hasUnquotedGlob = true;
    value += c;
    // 重定向目标 rem 是文件名；只有命令位置的 REM 才会吞掉注释文本
    if (!quote && !skipTarget && words.length === 0 && /^(?:rem\s|::)/i.test(source.slice(start))) {
      const newline = source.indexOf('\n', i);
      value = '';
      start = -1;
      i = newline < 0 ? source.length : newline;
    }
  }
  if (quote || (skipTarget && start < 0)) {
    unsupported = true;
    invalidSegment = true;
  }
  flushCommand(source.length);
  return { invocations: commands, unsupported };
}

// ─── 包装器（env / time / sudo / doas） ───

const WRAPPERS: Record<string, OptionTable> = {
  env: optionTable('-i --ignore-environment -0 --null -v --debug', '-u --unset -C --chdir'),
  time: optionTable(
    '-a --append -p --portability -v --verbose -q --quiet',
    '-o --output -f --format'
  ),
  sudo: optionTable(
    '-A --askpass -b --background -E --preserve-env -H --set-home -K --remove-timestamp -k --reset-timestamp -n --non-interactive -S --stdin',
    '-u --user -g --group -h --host -p --prompt -C --close-from -T --command-timeout -D --chdir -R --chroot'
  ),
  doas: optionTable('-A -n -s -S -L', '-u -C')
};

const ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

interface Unwrapped {
  words: CommandWord[];
  escalated: boolean;
  unsupported: boolean;
}

function unwrapCommand(input: CommandWord[], windows: boolean): Unwrapped {
  let words = input;
  let escalated = false;
  while (words.length) {
    const name = commandBasename(words[0]!, windows);
    if (!name) return { words: [], escalated, unsupported: true };
    const table = WRAPPERS[name];
    if (!table) return { words, escalated, unsupported: false };
    const parsed = parseOptions(words.slice(1), table, WRAPPER_SCAN);
    if (parsed.unsupported) return { words: [], escalated, unsupported: true };
    if (name === 'sudo' || name === 'doas') escalated = true;
    words = parsed.operands;
    if (name === 'env' || name === 'sudo' || name === 'doas') {
      while (words[0] && ASSIGNMENT_RE.test(words[0].value)) words = words.slice(1);
    }
  }
  return { words: [], escalated, unsupported: false };
}

// ─── git / find / rsync / CMD 内建删除 / robocopy / rm ───

const GIT_FRONT = optionTable(
  '--no-pager -P --paginate -p --literal-pathspecs --glob-pathspecs --noglob-pathspecs --icase-pathspecs --bare --no-replace-objects --no-optional-locks',
  '-C --git-dir --work-tree --namespace -c --config-env --super-prefix',
  '--exec-path'
);
const GIT_HELP = '-h --help';
const GIT_COMMON = `${GIT_HELP} -q --quiet -v --verbose`;
const GIT_RESET = optionTable(
  `${GIT_COMMON} --hard --soft --mixed --merge --keep -p --patch -N --intent-to-add --no-refresh --refresh --recurse-submodules --no-recurse-submodules`
);
const GIT_CLEAN = optionTable(
  `${GIT_COMMON} -f --force -d -x -X -n --dry-run --no-dry-run -i --interactive`,
  '-e --exclude'
);
const GIT_PUSH = optionTable(
  `${GIT_COMMON} -f --force --no-force --mirror --no-mirror -n --dry-run --no-dry-run --no-force-with-lease --force-if-includes --no-force-if-includes --all --branches --tags --delete -d --prune --atomic --no-atomic --porcelain --follow-tags --no-follow-tags --set-upstream -u --thin --no-thin --progress --no-progress --ipv4 -4 --ipv6 -6`,
  '--repo --receive-pack --exec -o --push-option',
  '--force-with-lease --signed --recurse-submodules'
);
const GIT_CHECKOUT = optionTable(
  `${GIT_COMMON} -f --force --no-force --detach --ours --theirs -m --merge --conflict -p --patch --ignore-other-worktrees --recurse-submodules --no-recurse-submodules --no-overlay --overlay`,
  '-b -B --orphan --conflict'
);
const GIT_RESTORE = optionTable(
  `${GIT_COMMON} -W --worktree --no-worktree -S --staged --no-staged --ours --theirs -m --merge -p --patch --ignore-unmerged --overlay --no-overlay --recurse-submodules --no-recurse-submodules`,
  '-s --source --conflict'
);
const GIT_FORCE = ['-f', '--force'];
const GIT_TREE = new Set(['.', './', ':/']);

function gitHasHelp(flags: string[]): boolean {
  return flags.includes('--help') || flags.includes('-h');
}

function matchGit(words: CommandWord[]): RuleMatch {
  const front = parseOptions(words, GIT_FRONT, WRAPPER_SCAN);
  if (front.unsupported || front.operands[0]?.dynamic) return undefined;
  const [head, ...args] = front.operands;
  if (!head) return false;
  let table: OptionTable;
  switch (head.value) {
    case 'reset':
      table = GIT_RESET;
      break;
    case 'clean':
      table = GIT_CLEAN;
      break;
    case 'push':
      table = GIT_PUSH;
      break;
    case 'checkout':
      table = GIT_CHECKOUT;
      break;
    case 'restore':
      table = GIT_RESTORE;
      break;
    case 'stash': {
      if (args[0]?.dynamic) return undefined;
      if (args[0]?.value !== 'clear') return false;
      const parsed = parseOptions(args.slice(1), optionTable(GIT_HELP), COMMAND_SCAN);
      return settleRule(!gitHasHelp(parsed.flags) && 'git-stash-clear', parsed);
    }
    case 'worktree': {
      if (args[0]?.dynamic) return undefined;
      if (args[0]?.value !== 'remove') return false;
      const parsed = parseOptions(
        args.slice(1),
        optionTable(`${GIT_HELP} -f --force --no-force`),
        COMMAND_SCAN
      );
      return settleRule(
        !gitHasHelp(parsed.flags) &&
          enabled(parsed.flags, GIT_FORCE, ['--no-force']) &&
          'git-worktree-force-remove',
        parsed
      );
    }
    default:
      return undefined;
  }
  const parsed = parseOptions(args, table, COMMAND_SCAN);
  const { flags, operands } = parsed;
  if (gitHasHelp(flags)) return false;
  const dryRun = enabled(flags, ['-n', '--dry-run'], ['--no-dry-run']);
  const force = enabled(flags, GIT_FORCE, ['--no-force']);
  switch (head.value) {
    case 'reset':
      return settleRule(
        enabled(flags, ['--hard'], ['--soft', '--mixed', '--merge', '--keep', '-p', '--patch']) &&
          'git-reset-hard',
        parsed
      );
    case 'clean':
      return settleRule(!dryRun && force && 'git-clean-force', parsed);
    case 'push': {
      const refspecs = flags.includes('--repo') ? operands : operands.slice(1);
      return settleRule(
        !dryRun &&
          (force ||
            enabled(flags, ['--force-with-lease'], ['--no-force-with-lease']) ||
            enabled(flags, ['--mirror'], ['--no-mirror']) ||
            refspecs.some((w) => w.value.startsWith('+'))) &&
          'git-push-force',
        parsed
      );
    }
    case 'checkout':
      return settleRule(
        (force || operands.some((w) => !w.dynamic && GIT_TREE.has(w.value))) && 'git-discard-tree',
        parsed
      );
    case 'restore': {
      const stagedOnly =
        enabled(flags, ['-S', '--staged'], ['--no-staged']) &&
        !enabled(flags, ['-W', '--worktree'], ['--no-worktree']);
      return settleRule(
        !stagedOnly &&
          operands.some((w) => !w.dynamic && GIT_TREE.has(w.value)) &&
          'git-discard-tree',
        parsed
      );
    }
    default:
      return false;
  }
}

const FIND_FLAGS = new Set(
  '-H -L -P -O0 -O1 -O2 -O3 -depth -d -x -xdev -mount -ignore_readdir_race -noignore_readdir_race -daystart -follow -noleaf -true -false -empty -readable -writable -executable -print -print0 -ls -prune -quit -a -and -o -or -not ! ( ) ,'.split(
    ' '
  )
);
const FIND_VALUES = new Set(
  '-D -f -name -iname -path -ipath -wholename -iwholename -regex -iregex -regextype -type -xtype -size -user -group -uid -gid -perm -links -inum -samefile -newer -anewer -cnewer -atime -ctime -mtime -amin -cmin -mmin -used -maxdepth -mindepth -printf -fprint -fprint0 -fls -files0-from'.split(
    ' '
  )
);
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir']);

/** 有限 find 表达式；未知 arity 后不把参数值猜成动作，不递归分析 exec 载荷 */
function matchFindDelete(args: CommandWord[]): RuleMatch {
  let expression = false;
  for (let i = 0; i < args.length; i++) {
    const word = args[i]!;
    const value = word.value;
    if (!expression && !value.startsWith('-') && !['!', '('].includes(value)) continue;
    if (word.dynamic) return undefined;
    // BSD 的 -d/-x 可位于起始路径前，不能提前进入表达式阶段
    if (['-H', '-L', '-P', '-O0', '-O1', '-O2', '-O3', '-d', '-x'].includes(value) && !expression) {
      continue;
    }
    if (['-D', '-f'].includes(value) && !expression) {
      if (!args[++i]) return undefined;
      continue;
    }
    expression = true;
    if (value === '-delete') return 'find-delete';
    if (FIND_EXEC.has(value)) {
      let closed = false;
      while (++i < args.length) {
        const token = args[i]!;
        if (
          !token.dynamic &&
          (token.value === ';' ||
            (token.value === '+' &&
              args[i - 1]?.value === '{}' &&
              ['-exec', '-execdir'].includes(value)))
        ) {
          closed = true;
          break;
        }
      }
      if (!closed) return undefined;
    } else if (
      value === '-fprintf' ||
      FIND_VALUES.has(value) ||
      /^-newer[acmBt][acmBt]$/.test(value)
    ) {
      i += value === '-fprintf' ? 2 : 1;
      if (!args[i]) return undefined;
    } else if (!FIND_FLAGS.has(value)) {
      return undefined;
    }
  }
  return false;
}

const RSYNC_DELETE_FLAGS = [
  '--delete',
  '--del',
  '--delete-before',
  '--delete-during',
  '--delete-delay',
  '--delete-after',
  '--delete-excluded'
];
const RSYNC = optionTable(
  `-a -r -v -q -z -h -P -p -t -g -o -D -l -H -A -X -u -c -n --dry-run --archive --recursive --verbose --quiet --compress --progress --partial --checksum --update --numeric-ids --ignore-errors --force --help --version ${RSYNC_DELETE_FLAGS.join(' ')}`,
  '-e --rsh -f --filter --include --exclude --include-from --exclude-from --files-from --rsync-path --log-file --out-format --backup-dir --suffix --chmod --chown --max-delete --timeout --bwlimit --compare-dest --copy-dest --link-dest'
);

const RM = optionTable(
  '-r -R --recursive -f --force -i -I --one-file-system --preserve-root --no-preserve-root -v --verbose -d --dir --help --version',
  '',
  '--interactive'
);

function matchCmdDelete(name: string, args: CommandWord[]): RuleMatch {
  if (args.length === 1 && args[0]!.value === '/?' && !args[0]!.dynamic) return false;
  const tree = name === 'rd' || name === 'rmdir';
  let recursive = false;
  let target = false;
  let unsupported = false;
  for (const word of args) {
    const value = word.value.toUpperCase();
    if (!value.startsWith('/') || word.dynamic) {
      target = true;
      continue;
    }
    for (const option of value.slice(1).split('/')) {
      if (option === 'S') recursive = true;
      else if (
        !['Q', '?', ...(!tree ? ['P', 'F'] : [])].includes(option) &&
        !(!tree && /^A(?::?[-RASHIO]*)$/.test(option))
      ) {
        unsupported = true;
      }
    }
  }
  if (target && (!tree || recursive)) return tree ? 'cmd-remove-tree' : 'cmd-delete-files';
  return unsupported ? undefined : false;
}

const ROBOCOPY_FLAGS = new Set(
  '/MIR /PURGE /L /S /E /Z /B /ZB /J /EFSRAW /SEC /COPYALL /NOCOPY /SECFIX /TIMFIX /CREATE /FAT /256 /PF /SJ /SL /NODCOPY /NOOFFLOAD /COMPRESS /A /M /XC /XN /XO /XX /XL /IM /IS /IT /XJ /FFT /DST /XJD /XJF /TBD /LFSM /X /V /TS /FP /BYTES /NS /NC /NFL /NDL /NP /ETA /TEE /NJH /NJS /UNICODE /NP /?'.split(
    ' '
  )
);
const ROBOCOPY_VALUES = new Set(
  '/LEV /COPY /DCOPY /A+ /A- /MON /MOT /RH /IPG /MT /IOMAXSIZE /IORATE /THRESHOLD /IA /XA /MAX /MIN /MAXAGE /MINAGE /MAXLAD /MINLAD /R /W /LFSM /LOG /LOG+ /UNILOG /UNILOG+'.split(
    ' '
  )
);

/** Robocopy 值选项用冒号绑定；XF/XD 列表遇到下一个斜杠开关结束 */
function matchRobocopyDelete(args: CommandWord[], dialect: 'cmd' | 'git-bash'): RuleMatch {
  if (args.length < 2) return false;
  let deletion = false;
  let listOnly = false;
  let paths = 0;
  let exclusions = false;
  for (const word of args) {
    const value = word.value.toUpperCase();
    if (word.dynamic) return deletion ? 'robocopy-delete' : undefined;
    // Git Bash 会把 /c/... 转为 Windows 盘符路径；这是 argv 语法，不是未知斜杠开关
    const drivePath = dialect === 'git-bash' && /^\/[a-z]\//i.test(word.value);
    if (!value.startsWith('/') || drivePath) {
      if (!exclusions) paths++;
      continue;
    }
    exclusions = value === '/XF' || value === '/XD';
    if (value === '/MIR' || value === '/PURGE') deletion = true;
    else if (value === '/L') listOnly = true;
    else if (value === '/XF' || value === '/XD' || ROBOCOPY_FLAGS.has(value)) continue;
    else if (value.includes(':') && ROBOCOPY_VALUES.has(value.split(':', 1)[0]!)) continue;
    // JOB 与未知 arity 后不能生成豁免，也不能撤销之前明确定位的删除
    else return deletion ? 'robocopy-delete' : undefined;
  }
  return paths >= 2 && deletion && !listOnly && 'robocopy-delete';
}

const INTERPRETERS = new Set([
  'bash',
  'sh',
  'zsh',
  'cmd',
  'powershell',
  'pwsh',
  'eval',
  'source',
  '.',
  'python',
  'python3',
  'node',
  'perl',
  'ruby'
]);

function matchInvocation(name: string, args: CommandWord[], dialect: 'posix' | 'cmd'): RuleMatch {
  const windows = dialect === 'cmd';
  if (name === 'git') return matchGit(args);
  if (INTERPRETERS.has(name)) return undefined;
  if (windows && ['rd', 'rmdir', 'del', 'erase'].includes(name)) {
    return matchCmdDelete(name, args);
  }
  if (!windows && name === 'find') return matchFindDelete(args);
  if (name === 'robocopy') return matchRobocopyDelete(args, windows ? 'cmd' : 'git-bash');
  if (name === 'rm') {
    const parsed = parseOptions(args, RM, COMMAND_SCAN);
    // BSD rm 在首个目标后不再解析选项；目标计数单独按该语义扫描
    const targets = parseOptions(args, RM, {
      ordering: 'stop-at-operand',
      unknown: 'continue'
    });
    return settleRule(
      (enabled(parsed.flags, ['-r', '-R', '--recursive']) ||
        enabled(parsed.flags, ['-f', '--force']) ||
        targets.operands.length >= 2 ||
        targets.operands.some((word) => word.hasUnquotedGlob)) &&
        'remove-critical-path',
      parsed
    );
  }
  if (!windows && name === 'rmdir') {
    const parsed = parseOptions(args, RM, COMMAND_SCAN);
    return settleRule(
      parsed.operands.some((word) => word.hasUnquotedGlob) && 'remove-critical-path',
      parsed
    );
  }
  if (['dd', 'mount', 'umount', 'mkfs'].includes(name) || /^mkfs\.[a-zA-Z0-9_-]+$/.test(name)) {
    // 只豁免独立且明确的查询形式，不能把参数值里的 --help 当成退出选项
    if (
      args.length === 1 &&
      !args[0]!.dynamic &&
      ['--help', '--version'].includes(args[0]!.value)
    ) {
      return false;
    }
    return !(name === 'mount' && args.length === 0) && 'system-storage';
  }
  if (['diskutil', 'fdisk', 'parted', 'gparted', 'shred'].includes(name)) return 'system-storage';
  if (['shutdown', 'reboot', 'halt', 'poweroff', 'killall', 'pkill'].includes(name)) {
    return 'system-power';
  }
  if (name === 'rsync') {
    const parsed = parseOptions(args, RSYNC, COMMAND_SCAN);
    return settleRule(
      !parsed.flags.some((f) => ['-n', '--dry-run', '--help', '--version'].includes(f)) &&
        parsed.flags.some((f) => RSYNC_DELETE_FLAGS.includes(f)) &&
        'rsync-delete',
      parsed
    );
  }
  return false;
}

// ─── 规则元数据与入口 ───

const RULE_META: Record<string, { category: DangerousBashCategory; label: string }> = {
  'remove-critical-path': { category: 'destructive-remove', label: '递归/强制或批量删除（rm）' },
  'find-delete': { category: 'destructive-remove', label: 'find -delete 批量删除' },
  'rsync-delete': { category: 'destructive-remove', label: 'rsync --delete 同步删除' },
  'cmd-delete-files': { category: 'destructive-remove', label: 'Windows del/erase 批量删除' },
  'cmd-remove-tree': { category: 'destructive-remove', label: 'Windows rd/rmdir 递归删除' },
  'robocopy-delete': { category: 'destructive-remove', label: 'robocopy /MIR 镜像删除' },
  'system-storage': { category: 'disk-write', label: '磁盘级写入/格式化/挂载操作' },
  'system-power': { category: 'self-modify', label: '系统电源/进程批量操作' },
  'git-reset-hard': { category: 'self-modify', label: 'git reset --hard 丢弃提交/工作区改动' },
  'git-clean-force': { category: 'self-modify', label: 'git clean 强制删除未跟踪文件' },
  'git-push-force': { category: 'self-modify', label: 'git push 强制覆写远端历史' },
  'git-discard-tree': { category: 'self-modify', label: 'git checkout/restore 丢弃工作区改动' },
  'git-stash-clear': { category: 'self-modify', label: 'git stash clear 清空储藏' },
  'git-worktree-force-remove': { category: 'self-modify', label: 'git worktree remove --force' },
  'privilege-escalation': { category: 'privilege-escalation', label: '提权命令（sudo/doas）' }
};

function buildMatch(ruleId: string): DangerousCommandMatch | null {
  const meta = RULE_META[ruleId];
  if (!meta) return null;
  return {
    ruleId,
    category: meta.category,
    reason: `命中危险命令规则（${meta.category} / ${ruleId}）：${meta.label}`
  };
}

function evaluateInvocation(
  input: CommandWord[],
  dialect: 'posix' | 'cmd'
): { rule: string | false; escalated: boolean } {
  const windows = dialect === 'cmd';
  let words = input;
  // 命令位的 VAR=value 赋值前缀（不是参数中的赋值）
  while (words[0] && ASSIGNMENT_RE.test(words[0].value)) words = words.slice(1);
  const unwrapped = unwrapCommand(words, windows);
  const escalated = unwrapped.escalated;
  const ws = unwrapped.words;
  if (!ws[0] || unwrapped.unsupported || ws[0].dynamic) {
    return { rule: escalated ? 'privilege-escalation' : false, escalated };
  }
  const name = commandBasename(ws[0], windows);
  if (!name) {
    return { rule: escalated ? 'privilege-escalation' : false, escalated };
  }
  const result = matchInvocation(name, ws.slice(1), dialect);
  if (typeof result === 'string') return { rule: result, escalated };
  if (escalated) return { rule: 'privilege-escalation', escalated: true };
  return { rule: false, escalated: false };
}

/**
 * 结构化危险命令匹配（POSIX shell + CMD 两遍词法）。
 * 命中返回规则元数据，未命中/超出有限文法返回 null（交给正则 denylist 与审批兜底）。
 */
export function matchDangerousCommand(command: string): DangerousCommandMatch | null {
  const trimmed = command.trim();
  if (!trimmed || command.length > MAX_COMMAND_LENGTH) return null;
  const passes: { invocations: CommandWord[][]; dialect: 'posix' | 'cmd' }[] = [
    { invocations: lexPosixInvocations(command).invocations, dialect: 'posix' },
    { invocations: analyzeCmdCommand(command).invocations, dialect: 'cmd' }
  ];
  for (const pass of passes) {
    for (const words of pass.invocations) {
      const { rule } = evaluateInvocation(words, pass.dialect);
      if (typeof rule === 'string') return buildMatch(rule);
    }
  }
  return null;
}
