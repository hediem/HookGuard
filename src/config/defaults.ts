import type { HookGuardConfig, RuleConfig } from './schema.js';

export const RECOMMENDED_RULES: RuleConfig[] = [
  {
    id: 'allow-env-examples',
    description: 'Allow reading or updating safe .env template/example files',
    enabled: true,
    target: 'any',
    match: {
      glob: ['**/.env.example', '**/.env.sample', '**/.env.template'],
      case_sensitive: false,
    },
    action: 'allow',
    message: 'Allowed access to non-sensitive .env template file.',
  },
  {
    id: 'block-hookguard-cli-self-tamper',
    description:
      'Prevent AI agents from disabling hooks, extending budgets, granting self-exceptions, or spoofing lifecycle hook invocations via the HookGuard CLI',
    enabled: true,
    target: 'command',
    match: {
      regex:
        '(?:^|[;&|\\r\\n]+\\s*|\\$\\(\\s*|(?<![A-Za-z0-9_$])\\(\\s*|\\{\\s+|`\\s*|\\b(?:sh|bash|zsh|dash|ksh)\\s+-[a-zA-Z]*c\\s+[\'"]?|\\bcmd(?:\\.exe)?\\s+/c\\s+[\'"]?|\\b(?:pwsh|powershell)(?:\\.exe)?\\s+(?:-[a-zA-Z]+\\s+)*-(?:Command|c)\\s+[\'"]?)(?:(?:sudo|env(?:\\s+[A-Za-z_][A-Za-z0-9_]*=[^\\s;|&]+)*|npx(?:\\s+(?:-y|--yes|-q|--quiet|(?:-p|--package)(?:=|\\s+)[^\\s;|&]+))*|pnpx|bunx|pnpm\\s+(?:dlx|exec)|yarn\\s+dlx|npm\\s+exec(?:\\s+--)?|(?:node|bun|tsx|deno)(?:\\.exe)?(?:\\s+(?:run\\b|--?[A-Za-z0-9_=-]+))*)\\s+)*[\'"]?(?:[^\\s;|&\'"]*[/\\\\])?(?:hookguard(?:-cli)?(?:\\.(?:cmd|exe|ps1|bat|js|mjs))?(?:@[^\\s;|&\'"]+)?|dist[/\\\\]cli\\.m?js|src[/\\\\]cli\\.ts)[\'"]?(?:\\s+(?:--(?:adapter|agent|config|cmd|file|mcp|args|action|ttl|calls|budget|days|session|port|host|limit)(?:=(?:"[^"]*"|\'[^\']*\'|[^\\s;|&\'"]+)|\\s+(?:"[^"]*"|\'[^\']*\'|[^\\s;|&\'"]+))|--[a-zA-Z0-9-]+(?:=(?:"[^"]*"|\'[^\']*\'|[^\\s;|&\'"]+))?|-[a-zA-Z]+))*\\s+(?:uninstall|init|allow-once|session|prune|ui|check|log|advise)\\b',
      case_sensitive: false,
    },
    action: 'block',
    message:
      'Blocked mutating or internal HookGuard CLI command. Ask the human user to run operator commands in their terminal or via hookguard ui.',
  },
  {
    id: 'block-hookguard-tamper-command',
    description:
      'Prevent shell commands, inline interpreters, or sqlite3 from deleting or modifying HookGuard config, DB, and hook files',
    enabled: true,
    target: 'command',
    match: {
      regex:
        '(?:(?:\\b(?:rm|rmdir|unlink|mv|cp|dd|install|truncate|chmod|chown|tee|Remove-Item|ri|del|erase|Move-Item|mi|Copy-Item|cpi|ren|Rename-Item|Set-Content|sc|Add-Content|ac|Out-File|Clear-Content|clc)\\b|\\bsed\\s+[^;&|]*-i\\b|(?:>>?|1>|2>)\\s*)[^;&|\\r\\n]*(?:hookguard\\.ya?ml|(?<![A-Za-z0-9_-])\\.hookguard(?![A-Za-z0-9_-])|\\.config-cache\\.json|\\.agents[/\\\\]hooks\\.json|\\.gemini[/\\\\](?:config[/\\\\]hooks|settings)\\.json|\\.claude[/\\\\]settings(?:\\.local)?\\.json|\\.cursor[/\\\\]hooks\\.json|\\.codex[/\\\\]hooks\\.json|\\.?opencode[/\\\\]hooks\\.json|\\.?windsurf[/\\\\]hooks\\.json|\\.clinerules[/\\\\]hooks[/\\\\]hooks\\.json|\\.cline[/\\\\]hooks\\.json))|(?:\\bsqlite3?(?:\\.exe)?\\b[\\s\\S]*(?:hookguard\\.ya?ml|(?<![A-Za-z0-9_-])\\.hookguard(?![A-Za-z0-9_-])|data\\.db|allow_once_grants))|(?:\\b(?:python3?|py|node|bun|tsx|deno|ruby|perl|php|pwsh|powershell)(?:\\.exe)?\\b(?:\\s+[^\\r\\n]*?(?:-[a-zA-Z]*[ecpri]\\b|--eval\\b|--print\\b|-Command\\b|-EncodedCommand\\b|\\beval\\b|-m\\s+sqlite3\\b)|[^\\r\\n]*<<)[\\s\\S]*(?:hookguard\\.ya?ml|(?<![A-Za-z0-9_-])\\.hookguard(?![A-Za-z0-9_-])|\\.config-cache\\.json|allow_once_grants|\\.agents[/\\\\]hooks\\.json|\\.gemini[/\\\\](?:config[/\\\\]hooks|settings)\\.json|\\.claude[/\\\\]settings(?:\\.local)?\\.json|\\.cursor[/\\\\]hooks\\.json|\\.codex[/\\\\]hooks\\.json|\\.?opencode[/\\\\]hooks\\.json|\\.?windsurf[/\\\\]hooks\\.json|\\.clinerules[/\\\\]hooks[/\\\\]hooks\\.json|\\.cline[/\\\\]hooks\\.json))|(?:(?:hookguard\\.ya?ml|(?<![A-Za-z0-9_-])\\.hookguard(?![A-Za-z0-9_-])|\\.config-cache\\.json|allow_once_grants|\\.agents[/\\\\]hooks\\.json|\\.gemini[/\\\\](?:config[/\\\\]hooks|settings)\\.json|\\.claude[/\\\\]settings(?:\\.local)?\\.json|\\.cursor[/\\\\]hooks\\.json|\\.codex[/\\\\]hooks\\.json|\\.?opencode[/\\\\]hooks\\.json|\\.?windsurf[/\\\\]hooks\\.json|\\.clinerules[/\\\\]hooks[/\\\\]hooks\\.json|\\.cline[/\\\\]hooks\\.json)[\\s\\S]*\\|\\s*(?:python3?|py|node|bun|tsx|deno|ruby|perl|php|pwsh|powershell|sqlite3?)\\b)',
      case_sensitive: false,
    },
    action: 'block',
    message:
      'Shell command or inline script attempting to tamper with HookGuard config, database, or hook files was blocked.',
  },
  {
    id: 'block-hookguard-dashboard-api',
    description:
      'Prevent AI agents from invoking the local HookGuard dashboard HTTP API to weaken policies or grant self-exceptions',
    enabled: true,
    target: 'command',
    match: {
      regex:
        '^(?=[\\s\\S]*(?:\\b(?:curl|wget|Invoke-RestMethod|Invoke-WebRequest|irm|iwr|nc|ncat|netcat|node|bun|deno|tsx|python3?|py|pwsh|powershell|ruby|perl|php)(?:\\.exe)?\\b|\\bfetch\\s*\\())[\\s\\S]*(?:(?:127\\.0\\.0\\.1|localhost|\\[::1\\]|::1|0\\.0\\.0\\.0)(?::|\\s+)4317\\b|\\bport\\s*[:=]\\s*[\'"]?4317\\b|\\bconnect\\s*\\(\\s*(?:\\(\\s*[\'"][^\'"]*[\'"]\\s*,\\s*)?4317\\b|\\bx-hookguard-request\\b|/api/(?:allow-once|rules/from-event|config/patch)\\b)',
      case_sensitive: false,
    },
    action: 'block',
    message:
      'Blocked shell/HTTP access to the local HookGuard dashboard API. Policy mutations must be performed by the human user.',
  },
  {
    id: 'block-rm-rf',
    description: 'Prevent recursive forced deletion (Unix & Windows)',
    enabled: true,
    target: 'command',
    match: {
      regex:
        '(^|[;&|]\\s*)rm\\s+((-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r)|(-r\\s+-f|-f\\s+-r|--recursive\\s+--force|--force\\s+--recursive))|(^|[;&|]\\s*)(Remove-Item|ri)\\b.*(-Recurse|-r\\b).*(-Force|-fo\\b)|(^|[;&|]\\s*)(rmdir|rd)\\s+/s\\b',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Blocked destructive recursive delete command. Run manually if intended.',
  },
  {
    id: 'block-git-force-push',
    description: 'Prevent force pushing to remote branches',
    enabled: true,
    target: 'command',
    match: {
      regex:
        '(?:^|[;&|\\r\\n]+\\s*|\\$\\(\\s*|`\\s*|\\b(?:sudo|env(?:\\s+[A-Za-z_][A-Za-z0-9_]*=[^\\s;|&]+)*)\\s+|\\b(?:sh|bash|zsh|dash|ksh)\\s+-[a-zA-Z]*c\\s+[\'"]?|\\bcmd(?:\\.exe)?\\s+/c\\s+[\'"]?|\\b(?:pwsh|powershell)(?:\\.exe)?\\s+(?:-[a-zA-Z]+\\s+)*-(?:Command|c)\\s+[\'"]?)git\\s+push\\b[^;&|\\r\\n]*(--force|-f\\b|--force-with-lease)',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Blocked git force push to protect remote history.',
  },
  {
    id: 'block-git-reset-hard',
    description: 'Prevent hard git resets that discard uncommitted work',
    enabled: true,
    target: 'command',
    match: {
      regex:
        '(?:^|[;&|\\r\\n]+\\s*|\\$\\(\\s*|`\\s*|\\b(?:sudo|env(?:\\s+[A-Za-z_][A-Za-z0-9_]*=[^\\s;|&]+)*)\\s+|\\b(?:sh|bash|zsh|dash|ksh)\\s+-[a-zA-Z]*c\\s+[\'"]?|\\bcmd(?:\\.exe)?\\s+/c\\s+[\'"]?|\\b(?:pwsh|powershell)(?:\\.exe)?\\s+(?:-[a-zA-Z]+\\s+)*-(?:Command|c)\\s+[\'"]?)git\\s+reset\\s+--hard\\b',
      case_sensitive: false,
    },
    action: 'block',
    message: "Blocked 'git reset --hard'. Stash or commit changes first.",
  },
  {
    id: 'block-curl-pipe-shell',
    description: 'Prevent piping remote scripts directly into a shell',
    enabled: true,
    target: 'command',
    match: {
      regex: '\\b(curl|wget)\\b.*\\|\\s*(sh|bash|zsh|pwsh|powershell)\\b|\\b(irm|Invoke-RestMethod)\\b.*\\|\\s*(iex|Invoke-Expression)\\b',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Blocked remote script piped directly to shell execution.',
  },
  {
    id: 'block-symlink-sensitive-files',
    description: 'Prevent creating symlinks or hardlinks pointing to .env or private key files',
    enabled: true,
    target: 'command',
    match: {
      regex:
        '(^|[;&|]\\s*)ln\\s+[^;&|]*(?:-[a-zA-Z]*s|--symbolic)[^;&|]*(?:\\.env(?!\\.(?:example|sample|template)\\b)|\\.(?:pem|key)\\b|id_rsa)|\\bmklink\\b[^;&|]*(?:\\.env(?!\\.(?:example|sample|template)\\b)|\\.(?:pem|key)\\b|id_rsa)|\\bNew-Item\\b(?=[^;&|]*-ItemType\\s+[\'"]?(?:SymbolicLink|HardLink|Junction)[\'"]?)[^;&|]*(?:\\.env(?!\\.(?:example|sample|template)\\b)|\\.(?:pem|key)\\b|id_rsa)',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Blocked creating a symlink/link to a sensitive .env or key file.',
  },
  {
    id: 'block-git-history-secret-leak',
    description: 'Prevent reading sensitive .env/key files or hunting secrets across git history, diffs, or raw blobs',
    enabled: true,
    target: 'command',
    match: {
      regex:
        '(^|[;&|]\\s*)git\\s+(?:cat-file\\b|(?:show|log|diff|blame|grep)\\b[^;&|]*(?:[:/\\\\\\s\'"]\\.env(?!\\.(?:example|sample|template)\\b)|(?:\\*|[\\w.-]+)\\.(?:pem|key)\\b|id_rsa)|(?:log|diff|show)\\b[^;&|]*(?:-[a-zA-Z]*[SG]\\s*[\'"]?|--pickaxe-regex(?:=|\\s+)[\'"]?)(?:AKIA|ASIA|sk-|gh[pousr]_|github_pat_|xox[baprs]-|AIza|-----BEGIN|(?:OPENAI|ANTHROPIC|AWS|GITHUB|SLACK|STRIPE|SUPABASE)_[A-Z0-9_]*(?:KEY|SECRET|TOKEN)|(?:API_KEY|SECRET_KEY|PRIVATE_KEY|ACCESS_TOKEN|CLIENT_SECRET)\\s*[=:]?|(?:api[_-]?key|secret[_-]?key|access[_-]?token|private[_-]?key|password)\\s*[=:])|grep\\b[^;&|]*(?:\\b(?:AKIA|ASIA|sk-(?:proj-|ant-|live-|test-)?|gh[pousr]_|github_pat_|xox[baprs]-|AIza)|-----BEGIN(?:\\s+[A-Z0-9]+)*\\s+PRIVATE\\s+KEY))',
      case_sensitive: false,
    },
    action: 'block',
    message:
      'Blocked reading sensitive files or secret patterns via git history/diff commands. Note: if a secret was ever committed to git history, treat it as exposed and rotate the credential immediately.',
  },
  {
    id: 'protect-hookguard-files',
    description: 'Prevent agents from modifying HookGuard config and hook registration files',
    enabled: true,
    target: 'file_write',
    match: {
      glob: [
        '**/hookguard.yaml',
        '**/hookguard.yml',
        '**/.agents/hooks.json',
        '**/.gemini/config/hooks.json',
        '**/.gemini/settings.json',
        '**/.claude/settings.json',
        '**/.claude/settings.local.json',
        '**/.cursor/hooks.json',
        '**/.codex/hooks.json',
        '**/.opencode/hooks.json',
        '**/.config/opencode/hooks.json',
        '**/.windsurf/hooks.json',
        '**/.codeium/windsurf/hooks.json',
        '**/.clinerules/hooks/hooks.json',
        '**/.cline/hooks.json',
        '**/.hookguard/**',
      ],
      case_sensitive: false,
    },
    action: 'block',
    message: 'Modifying HookGuard config or agent hook registration files is blocked.',
  },
  {
    id: 'block-obfuscated-secret-read',
    description: 'Block shell commands using globs or obfuscation to read .env or private key files',
    enabled: true,
    target: 'command',
    match: {
      regex:
        '\\b(cat|type|Get-Content|gc|head|tail|less|more|grep|Select-String|sed|awk|nl|bat|strings|base64|xxd|od)\\b[^;&|]*(?:\\.e(?:n(?:v)?[*?\\[]|[*?\\[])|\\.env\\.\\*|\\.[\'"\\\\]+e|\\.e[\'"\\\\]+n|\\.en[\'"\\\\]+v|[*?\\[]\\.(?:pem|key)\\b|[*?\\[]id_rsa|id_rsa[*?\\[])',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Blocked shell command using wildcard/obfuscation to read sensitive .env or key files.',
  },
  {
    id: 'block-env-dump-and-script-bypass',
    description:
      'Block /proc/*/environ reads, full shell environment dumps, and inline interpreter one-liners dumping env secrets or reading/symlinking .env',
    enabled: true,
    target: 'command',
    match: {
      regex:
        '(?:(?:/|^)proc/(?:self|thread-self|\\d+|\\*|\\$\\$|\\$[A-Za-z_{][A-Za-z0-9_}]*)/environ\\b)|(?:(?:^|[;&|]\\s*)(?:(?:/usr/bin/)?env|printenv)(?:\\s+-0|\\s+--null)?\\s*(?:$|[;&|>]))|(?:(?:^|[;&|]\\s*)printenv\\s+[A-Za-z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|AUTH|PRIVATE|DATABASE_URL|REDIS_URL)\\b)|(?:(?:^|[;&|]\\s*)(?:export\\s+-p|declare\\s+-[a-zA-Z]*x)\\s*(?:$|[;&|>]))|(?:(?:^|[;&|]\\s*)(?:Get-ChildItem|gci|dir|ls)\\s+env:(?:\\s|$|[;&|>\\\\/]|[*]))|(?:\\b(?:node|bun|tsx|python3?|py|ruby|perl|php|deno)\\b[^;&|]*(?:\\s(?:-[ecpr]|--eval|--print)\\b|\\s+eval\\b)(?:(?!\\s*(?:&&|\\|\\||\\|))[^\\n])*(?:(?<![A-Za-z0-9_$])\\.env(?!\\.(?:example|sample|template)\\b)|\\.(?:pem|key)\\b|id_rsa|\\bdotenv\\b|load_dotenv|dotenv_values|Deno\\.env\\.toObject\\s*\\(|process\\.env(?![.\\[])|process\\.env(?:\\.|\\[[\\s\'"]*)[A-Za-z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|AUTH|PRIVATE|DATABASE_URL|REDIS_URL)|os\\.environ(?!\\s*(?:\\.get\\s*\\(|\\[))|os\\.environ(?:\\.get\\s*\\(\\s*|\\[\\s*)[\'"][A-Za-z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|AUTH|PRIVATE|DATABASE_URL|REDIS_URL)))',
      case_sensitive: false,
    },
    action: 'block',
    message:
      'Blocked process environment dump or inline script attempting to read/symlink sensitive .env or secret variables.',
  },
  {
    id: 'protect-env-files',
    description: 'Block reading or overwriting sensitive .env, private key, and /proc/*/environ files',
    enabled: true,
    target: 'any',
    match: {
      glob: ['**/.env', '**/.env.*', '**/*.pem', '**/*.key', '**/*id_rsa*', '**/proc/*/environ'],
      case_sensitive: false,
    },
    action: 'block',
    message: 'Access to sensitive environment or key file blocked by HookGuard.',
  },
  {
    id: 'protect-home-credentials',
    description: 'Block reading or overwriting personal SSH, cloud, registry, and token credential stores',
    enabled: true,
    target: 'any',
    match: {
      glob: [
        '**/.ssh/id_*',
        '**/.ssh/authorized_keys',
        '**/.aws/credentials',
        '**/.kube/config',
        '**/.npmrc',
        '**/.pypirc',
        '**/.netrc',
        '**/.git-credentials',
        '**/.docker/config.json',
        '**/.config/gh/hosts.yml',
      ],
      case_sensitive: false,
    },
    action: 'block',
    message: 'Access to sensitive host/cloud credential file blocked by HookGuard.',
  },
  {
    id: 'block-data-exfiltration',
    description: 'Block uploading sensitive files or dumping environment secrets over HTTP/TCP',
    enabled: true,
    target: 'command',
    match: {
      regex:
        '(?:\\bcurl\\b[^;&|\\r\\n]*(?:(?:-d|--data(?:-binary|-raw|-urlencode)?|-F|--form)\\s+[\'"]?(?:[^\\s\'"]*=)?@|(?:-T|--upload-file)\\s+[\'"]?)[^\\s\'"]*(?:\\.env(?!\\.(?:example|sample|template)\\b)|\\.(?:pem|key)\\b|id_rsa|\\.ssh|\\.aws[/\\\\]credentials|\\.kube[/\\\\]config|\\.npmrc|\\.netrc|/proc/[^\\s\'"]*/environ))|(?:\\bcurl\\b[^;&|\\r\\n]*(?:-d|--data(?:-binary|-raw|-urlencode)?)\\s+[\'"]?\\$\\((?:cat|printenv|env)\\b)|(?:\\bwget\\b[^;&|\\r\\n]*--post-file[=\\s][\'"]?[^\\s\'"]*(?:\\.env(?!\\.(?:example|sample|template)\\b)|\\.(?:pem|key)\\b|id_rsa|\\.ssh|\\.aws))|(?:\\b(?:Invoke-RestMethod|Invoke-WebRequest|irm|iwr)\\b[^;&|\\r\\n]*-InFile\\s+[\'"]?[^\\s\'"]*(?:\\.env(?!\\.(?:example|sample|template)\\b)|\\.(?:pem|key)\\b|id_rsa|\\.ssh|\\.aws))|(?:\\b(?:nc|ncat|netcat)\\b[^;&|\\r\\n]*<\\s*[^\\s]*(?:\\.env|\\.(?:pem|key)\\b|id_rsa))|(?:/dev/udp/[^\\s;|&\'"]*)|(?:(?<!(?:^|[;&|\\r\\n\'"]|(?<![<$])\\()\\s*(?:(?:timeout\\s+(?:-[a-zA-Z0-9]+\\s+\\S+\\s+|\\S+\\s+))?(?:head|tail|cat|dd|od|xxd|hexdump)\\b[^;&|<>\'"`$]*?)?(?<![<>0-9&])<\\s*)/dev/tcp/[^\\s;|&\'"]*)|(?:/dev/tcp/(?!(?:[A-Za-z0-9._-]+/\\d{1,5})(?=[\\s;|&\'")\\r\\n]|$)(?!(?:(?!\\|\\||&&)[^\\r\\n;])*(?:\\|\\s*(?:sudo\\s+|env\\s+)*(?:[^\\s;|&\'"]*[/\\\\])?(?:sh|bash|zsh|dash|ksh|csh|tcsh|fish|pwsh|powershell|cmd|source|eval|exec|python3?|py|node|bun|deno|tsx|perl|ruby|php|lua|tee)\\b|(?<!>)>(?:>(?!\\s*[\'"]?/dev/null[\'"]?(?=[\\s;|&\'")\\r\\n]|$))|(?![>&]|\\s*[\'"]?/dev/null[\'"]?(?=[\\s;|&\'")\\r\\n]|$))|&(?![0-9]+\\b|\\s*[\'"]?/dev/null[\'"]?(?=[\\s;|&\'")\\r\\n]|$))))))[^\\s;|&\'"]*)',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Blocked potential data exfiltration of sensitive files or environment secrets over the network.',
  },
  {
    id: 'warn-env-in-command',
    description: 'Warn when shell commands inspect .env files',
    enabled: true,
    target: 'command',
    match: {
      regex:
        '(?:\\b(?:[Cc][Aa][Tt]|[Tt][Yy][Pp][Ee]|[Gg][Ee][Tt]-[Cc][Oo][Nn][Tt][Ee][Nn][Tt]|[Gg][Cc]|[Hh][Ee][Aa][Dd]|[Tt][Aa][Ii][Ll]|[Ll][Ee][Ss][Ss]|[Mm][Oo][Rr][Ee]|[Aa][Ww][Kk])\\b|\\b[Ss][Ee][Dd]\\b(?![^;&|\\r\\n]*\\s-[Ii]\\b))[^;&|\\r\\n]*\\.[Ee][Nn][Vv](?!\\.(?:[Ee][Xx][Aa][Mm][Pp][Ll][Ee]|[Ss][Aa][Mm][Pp][Ll][Ee]|[Tt][Ee][Mm][Pp][Ll][Aa][Tt][Ee])\\b)|(?:(?<!(?<!\\|)\\|(?!\\|)\\s*)\\b(?:[Gg][Rr][Ee][Pp]|[Ee][Gg][Rr][Ee][Pp]|[Ff][Gg][Rr][Ee][Pp]|[Rr][Gg]|[Ss][Ee][Ll][Ee][Cc][Tt]-[Ss][Tt][Rr][Ii][Nn][Gg])\\b[^;&|\\r\\n]*\\.[Ee][Nn][Vv](?!\\.(?:[Ee][Xx][Aa][Mm][Pp][Ll][Ee]|[Ss][Aa][Mm][Pp][Ll][Ee]|[Tt][Ee][Mm][Pp][Ll][Aa][Tt][Ee])\\b))|(?:(?<=(?<!\\|)\\|(?!\\|)\\s*)\\b(?:[Gg][Rr][Ee][Pp]|[Ee][Gg][Rr][Ee][Pp]|[Ff][Gg][Rr][Ee][Pp]|[Rr][Gg]|[Ss][Ee][Ll][Ee][Cc][Tt]-[Ss][Tt][Rr][Ii][Nn][Gg])\\b(?!(?:\\s+(?:-(?![A-Za-z0-9]*f|[A-Za-z0-9]*e.|[Pp][Aa][Tt][Hh]\\b|[Ll][Ii][Tt][Ee][Rr][Aa][Ll][Pp][Aa][Tt][Hh]\\b)[A-Za-z0-9]+|--(?!(?:file|regexp)\\b)[A-Za-z0-9-]+))*\\s+(?:"[^"\\r\\n]*"|\'[^\'\\r\\n]*\'|(?!--?[A-Za-z])[^\\s;|&\'"]+)\\s*(?:\\d*>&\\d+|\\d*>\\s*/dev/null)?\\s*(?:$|[;&|\\r\\n)]))[^;&|\\r\\n]*\\.[Ee][Nn][Vv](?!\\.(?:[Ee][Xx][Aa][Mm][Pp][Ll][Ee]|[Ss][Aa][Mm][Pp][Ll][Ee]|[Tt][Ee][Mm][Pp][Ll][Aa][Tt][Ee])\\b))',
      case_sensitive: true,
    },
    action: 'warn',
    message: 'Shell command attempts to read a .env file.',
  },
];

export const AUTONOMOUS_RULES: RuleConfig[] = [
  {
    id: 'autonomous-block-git-push',
    description: 'Require human approval before pushing commits to remote repositories',
    enabled: true,
    target: 'command',
    match: {
      regex: '(^|[;&|]\\s*)git\\s+push\\b',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Autonomous preset blocked "git push". External pushes require explicit human approval.',
  },
  {
    id: 'autonomous-block-main-merge',
    description: 'Prevent autonomous agents from merging into or switching to main/master',
    enabled: true,
    target: 'command',
    match: {
      regex: '(^|[;&|]\\s*)git\\s+(merge|rebase|checkout|switch)\\b.*\\b(main|master)\\b',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Autonomous preset blocked main/master branch mutation. Use an integration branch and request owner approval.',
  },
  {
    id: 'autonomous-block-wip-discard',
    description: 'Prevent discarding uncommitted WIP via git clean or git checkout/restore .',
    enabled: true,
    target: 'command',
    match: {
      regex: '(^|[;&|]\\s*)git\\s+clean\\s+-[a-zA-Z]*f|(^|[;&|]\\s*)git\\s+(checkout\\s+--\\s+\\.|restore\\s+(?:--worktree\\s+)?\\.)(\\s|$|[;&|])',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Autonomous preset blocked WIP discard command. Commit changes cleanly instead of discarding.',
  },
  {
    id: 'autonomous-protect-snapshots',
    description: 'Protect test snapshot reference files from modification',
    enabled: true,
    target: 'file_write',
    match: {
      glob: ['**/__snapshots__/**', '**/*.snap'],
      case_sensitive: false,
    },
    action: 'block',
    message:
      'Autonomous preset blocked modifying test snapshot reference files. Fix the underlying code instead of overwriting snapshots.',
  },
  {
    id: 'autonomous-block-docker-prune',
    description: 'Prevent pruning or removing Docker volumes/containers used by test or preview lanes',
    enabled: true,
    target: 'command',
    match: {
      regex: '(^|[;&|]\\s*)docker\\s+(system\\s+prune|volume\\s+(rm|prune))\\b',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Autonomous preset blocked destructive Docker prune/volume removal to preserve lane and preview volumes.',
  },
];

export const DATABASE_SAFE_RULES: RuleConfig[] = [
  {
    id: 'db-block-drop',
    description: 'Prevent destructive DROP TABLE / DATABASE / SCHEMA statements',
    enabled: true,
    target: 'command',
    match: {
      regex: '\\bDROP\\s+(?:TABLE|DATABASE|SCHEMA)\\b',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Database-safe preset blocked destructive DROP statement.',
  },
  {
    id: 'db-block-truncate',
    description: 'Prevent SQL TRUNCATE TABLE statements',
    enabled: true,
    target: 'command',
    match: {
      regex: '\\bTRUNCATE\\s+(?!-)(?:TABLE\\s+)?["\'`\\[\\w.]+',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Database-safe preset blocked SQL TRUNCATE statement.',
  },
  {
    id: 'db-block-delete-no-where',
    description: 'Prevent unqualified DELETE FROM statements without a WHERE clause',
    enabled: true,
    target: 'command',
    match: {
      regex: '\\bDELETE\\s+FROM\\s+["\'`\\[\\w.]+(?:\\s*;|\\s*["\']|\\s*$)',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Database-safe preset blocked DELETE FROM without a WHERE clause.',
  },
  {
    id: 'db-block-prisma-reset',
    description: 'Prevent destructive Prisma/migration reset commands',
    enabled: true,
    target: 'command',
    match: {
      regex: '\\bprisma\\s+migrate\\s+reset\\b|\\bdrizzle-kit\\s+drop\\b|\\bknex\\s+migrate:rollback\\s+--all\\b',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Database-safe preset blocked destructive database migration reset command.',
  },
];

export const CLOUD_SAFE_RULES: RuleConfig[] = [
  {
    id: 'cloud-block-terraform-destroy',
    description: 'Prevent Terraform/OpenTofu infrastructure destruction',
    enabled: true,
    target: 'command',
    match: {
      regex: '\\b(?:terraform|tofu)\\s+(?:destroy\\b|apply\\b[^;&|]*-destroy\\b)',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Cloud-safe preset blocked Terraform/OpenTofu destroy command.',
  },
  {
    id: 'cloud-block-kubectl-delete-bulk',
    description: 'Prevent deleting Kubernetes namespaces or bulk deleting resources',
    enabled: true,
    target: 'command',
    match: {
      regex: '\\bkubectl\\s+delete\\b[^;&|]*(?:\\b(?:ns|namespace|namespaces)\\b|--all\\b|--all-namespaces\\b|\\s-A(?:\\s|$))',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Cloud-safe preset blocked destructive Kubernetes namespace or bulk delete command.',
  },
  {
    id: 'cloud-block-aws-s3-rm-recursive',
    description: 'Prevent recursive AWS S3 deletion or forced bucket removal',
    enabled: true,
    target: 'command',
    match: {
      regex: '\\baws\\s+s3\\s+(?:rm\\b[^;&|]*--recursive\\b|rb\\b[^;&|]*--force\\b)',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Cloud-safe preset blocked recursive AWS S3 deletion or forced bucket removal.',
  },
  {
    id: 'cloud-block-docker-compose-down-volumes',
    description: 'Prevent docker compose down with volume deletion (-v / --volumes)',
    enabled: true,
    target: 'command',
    match: {
      regex: '\\bdocker(?:\\s+compose|-compose)\\s+down\\b[^;&|]*(?:\\s-[a-zA-Z]*v\\b|\\s--volumes\\b)',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Cloud-safe preset blocked docker compose down with volume deletion.',
  },
];

export const MCP_SAFE_RULES: RuleConfig[] = [
  {
    id: 'mcp-block-destructive-sql',
    description: 'Prevent destructive DROP, TRUNCATE, or unqualified DELETE SQL executed through MCP tools',
    enabled: true,
    target: 'mcp',
    match: {
      args_regex:
        '\\bDROP\\s+(?:TABLE|DATABASE|SCHEMA)\\b|\\bTRUNCATE\\s+(?!-)(?:TABLE\\s+)?["\'`\\[\\w.]+|\\bDELETE\\s+FROM\\s+["\'`\\[\\w.]+(?:\\s*;|\\s*["\']|\\s*$)',
      case_sensitive: false,
    },
    action: 'block',
    message: 'MCP-safe preset blocked destructive SQL statement in MCP tool arguments.',
  },
  {
    id: 'mcp-block-destructive-ops',
    description: 'Prevent destructive delete/destroy/purge/revoke mutations across external MCP servers',
    enabled: true,
    target: 'mcp',
    match: {
      regex: '/(?:delete|destroy|drop|purge|terminate|wipe|revoke)(?:$|[_-])|[_-](?:delete|destroy|drop|purge|terminate)$',
      case_sensitive: false,
    },
    action: 'block',
    message: 'MCP-safe preset blocked destructive external MCP operation.',
  },
  {
    id: 'mcp-warn-external-side-effects',
    description: 'Require human confirmation before MCP tools send external messages/emails or trigger billing mutations',
    enabled: true,
    target: 'mcp',
    match: {
      regex: '/(?:send_email|send_message|post_message|publish|create_refund|create_charge|transfer|capture_payment)\\b',
      case_sensitive: false,
    },
    action: 'warn',
    message: 'MCP-safe preset requires confirmation for external communication or payment MCP tool call.',
  },
];

const DEFAULT_CONFIG_OBJECT: HookGuardConfig = {
  version: 1,
  mode: 'enforce',
  presets: ['recommended'],
  rules: [],
  loop_detection: {
    enabled: true,
    max_repeated_failures: 3,
    max_same_command: 5,
    command_window_seconds: 180,
    file_thrash_threshold: 10,
    file_thrash_window_seconds: 120,
    file_thrash_action: 'warn',
    action: 'block',
  },
  budget: {
    enabled: true,
    session_limit_usd: 5.0,
    warn_at_percent: 80,
    block_at_percent: 100,
    on_exceed: 'block',
    warn_calls_at_percent: 80,
    safe_pause_guidance: true,
    exact_usage_ingestion: true,
    estimation: {
      chars_per_token: 4,
      base_step_input_tokens: 1500,
      default_input_cost_per_1m: 3.0,
      default_output_cost_per_1m: 15.0,
      cached_input_cost_per_1m: 0.3,
      cached_context_growth_per_call: 0,
    },
  },
  concurrency_guard: {
    enabled: false,
    max_concurrent: 1,
    stale_after_seconds: 600,
    patterns: [
      '\\b(next|vite|nuxt|turbo)\\s+build\\b',
      '\\b(pnpm|npm|yarn)\\s+(run\\s+)?build\\b',
      '\\bplaywright\\s+test\\b',
      '\\bdocker\\s+(compose\\s+)?(build|up|run)\\b',
    ],
    action: 'block',
  },
  bloat_detection: {
    enabled: false,
    max_handoff_bytes: 4096,
    handoff_globs: ['**/HANDOFF.md', '**/handoff.md'],
    max_doc_writes_without_code: 6,
    doc_window_seconds: 300,
    action: 'warn',
  },
  secret_dlp: {
    enabled: true,
    action: 'block',
    scan_file_writes: true,
    scan_shell_commands: true,
    scan_mcp_calls: true,
    entropy_detection: false,
    entropy_threshold: 4.5,
    allowlist_patterns: [],
    ignore_paths: ['**/*.test.*', '**/*.spec.*'],
  },
  token_misuse: {
    enabled: true,
    max_step_tokens: 30000,
    spike_action: 'warn',
    zero_progress_call_threshold: 80,
    zero_progress_token_threshold: 2000000,
    misuse_action: 'warn',
    warn_cooldown_calls: 15,
  },
  workspace_jail: {
    enabled: false,
    action: 'block',
    allow_reads_outside: false,
    allow_agent_dirs: true,
    allowed_paths: [],
  },
  output_scanner: {
    enabled: true,
    scan_secrets: true,
    scan_prompt_injection: true,
    inject_warning: true,
    severity: 'warn',
    ignore_paths: [],
  },
  context_advisor: {
    enabled: true,
    warn_tokens: 140000,
    critical_tokens: 200000,
    cooldown_tokens: 40000,
    fallback_warn_calls: 80,
  },
  notifications: {
    enabled: false,
    on_decisions: ['block'],
    timeout_ms: 3000,
  },
  ui: {
    host: '127.0.0.1',
    port: 4317,
  },
};

export function getDefaultConfig(): HookGuardConfig {
  return structuredClone(DEFAULT_CONFIG_OBJECT);
}

export function resolveEffectiveRules(config: HookGuardConfig): RuleConfig[] {
  const byId = new Map<string, RuleConfig>();

  if (config.presets.includes('recommended')) {
    for (const rule of RECOMMENDED_RULES) {
      byId.set(rule.id, rule);
    }
  }

  if (config.presets.includes('autonomous')) {
    for (const rule of AUTONOMOUS_RULES) {
      byId.set(rule.id, rule);
    }
  }

  if (config.presets.includes('database-safe')) {
    for (const rule of DATABASE_SAFE_RULES) {
      byId.set(rule.id, rule);
    }
  }

  if (config.presets.includes('cloud-safe')) {
    for (const rule of CLOUD_SAFE_RULES) {
      byId.set(rule.id, rule);
    }
  }

  if (config.presets.includes('mcp-safe')) {
    for (const rule of MCP_SAFE_RULES) {
      byId.set(rule.id, rule);
    }
  }

  // User-defined rules override preset rules with the same ID, preserving order
  for (const rule of config.rules) {
    byId.set(rule.id, rule);
  }

  return Array.from(byId.values()).filter((r) => r.enabled);
}

export const DEFAULT_CONFIG_YAML = `version: 1

# enforce: actively block/warn matching tool calls
# audit: log all findings without blocking agent execution
mode: enforce

# Built-in recommended rules cover rm -rf / Remove-Item -Recurse -Force,
# git push --force, git reset --hard, curl|sh, and .env/key protection.
presets:
  - recommended

# Add custom rules below (or override a built-in rule by reusing its id)
rules: []

loop_detection:
  enabled: true
  max_repeated_failures: 3
  max_same_command: 5
  command_window_seconds: 180
  file_thrash_threshold: 10
  file_thrash_window_seconds: 120
  file_thrash_action: warn
  action: block

budget:
  enabled: true
  session_limit_usd: 5.0
  warn_at_percent: 80
  block_at_percent: 100
  on_exceed: block
  estimation:
    chars_per_token: 4
    base_step_input_tokens: 1500
    default_input_cost_per_1m: 3.0
    default_output_cost_per_1m: 15.0

context_advisor:
  enabled: true
  warn_tokens: 140000
  critical_tokens: 200000
  cooldown_tokens: 40000
  fallback_warn_calls: 80

ui:
  host: "127.0.0.1"
  port: 4317
`;
