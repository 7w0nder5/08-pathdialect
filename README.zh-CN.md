# PathDialect · 交付前检查跨平台文件名

同一个目录里有 `Readme` 和 `README`，复制到不区分大小写的文件系统时就会冲突。PathDialect 会把这两个路径列在同一条 `ascii-case-collision` 记录中。它还会检查 Windows 保留名、Unicode 规范化冲突和链接。扫描只读取目录项，不读取文件内容，也不改名。

[English](README.md)

## 先检查仓库的源码目录

使用 Node.js 22.21.0 或更高版本。换成自己的目录时，把 `./src` 替换为目标路径。

```sh
node ./bin/pathdialect.js check ./src
```

从仓库安装后，可以使用 `pathdialect` 可执行文件。完整命令面只有：

```text
pathdialect check <root>
pathdialect --help
pathdialect --version
```

其他选项、缩写、额外参数和 `--` 分隔符均不接受。`--version` 精确输出 `pathdialect 0.1.0`，并以 LF 结尾。

## 在单个平台复查跨平台问题

在隔离的临时目录中执行两次真实扫描：

```sh
npm run demo
```

演示先创建分解形式的 `Cafe\u0301.txt`，核对退出码 `1` 与 `non-nfc` JSON；再换成 NFC 形式 `Caf\u00e9.txt`，核对退出码 `0`。脚本会断言精确输出并清理临时目录，不改名项目文件。CI 会在 Linux、Windows 和 macOS 上执行同一演示。

`Readme` 和 `README` 这类大小写冲突无法在所有支持的卷上创建。可用 `node --test test/policy.test.js` 独立复核固定规则，扫描测试则覆盖文件系统遍历。

[命名规则](src/policy.js) · [规则测试](test/policy.test.js) · [目录测试](test/scan.test.js)

## `portable-v1` profile

profile 包含以下八条精确命名的规则。所有名称规则都以单个原始目录项名称段为输入。NFC 和 ASCII 折叠分别独立作用于原始名称；一条规则的转换结果不会成为另一条规则的输入。

| 规则 | 精确条件 |
| --- | --- |
| `non-nfc` | 原始名称作为 JavaScript 字符串，与 `name.normalize("NFC")` 不完全相等。 |
| `nfc-collision` | 同一目录中的两个或更多不同原始名称产生相同的 NFC 字符串。 |
| `ascii-case-collision` | 同一目录中的两个或更多不同原始名称，在仅把 ASCII `A` 至 `Z` 映射为 `a` 至 `z` 后相等；不折叠任何其他字符。 |
| `windows-forbidden-character` | 名称包含下文列出的 Windows 禁用字符或 U+0000 至 U+001F。 |
| `windows-reserved-name` | 名称中第一个 `.` 之前的部分，经仅限 ASCII 的大小写折叠后，匹配下文固定保留名之一。 |
| `windows-trailing-dot-or-space` | 名称以 U+002E FULL STOP 或 U+0020 SPACE 结尾。 |
| `symbolic-link` | 观察到的条目是符号链接；只报告，不跟随。 |
| `non-regular-entry` | 观察到的条目既不是普通文件、普通目录，也不是符号链接。 |

`windows-forbidden-character` 使用的九个字符精确为：`<`、`>`、`:`、`"`、`/`、`\`、`|`、`?`、`*`。它还拒绝 U+0000 至 U+001F。

保留名列表固定为：

```text
CON, PRN, AUX, NUL,
COM1, COM2, COM3, COM4, COM5, COM6, COM7, COM8, COM9,
COM¹, COM², COM³,
LPT1, LPT2, LPT3, LPT4, LPT5, LPT6, LPT7, LPT8, LPT9,
LPT¹, LPT², LPT³
```

“取第一个 `.` 之前的部分”意味着 `NUL.txt` 和 `NUL.tar.gz` 都按 `NUL` 检查；仅限 ASCII 的折叠也使 `nul.txt` 对本规则等价。PathDialect 不执行完整 Unicode 大小写折叠。

Unicode 操作遵循 [Unicode Standard Annex #15: Unicode Normalization Forms](https://www.unicode.org/reports/tr15/)。Windows 字符、设备名和尾随字符规则依据 Microsoft 的 [Naming Files, Paths, and Namespaces](https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file)。Microsoft 的[大小写敏感性说明](https://learn.microsoft.com/en-us/azure/devops/repos/git/case-sensitivity)解释了仅大小写不同的名称为什么会在常见开发系统间表现不同。这些来源用于确定固定 profile；PathDialect 不模拟操作系统或文件系统。

## 根目录与遍历合同

`<root>` 必须由非空路径解析到现存普通目录，且根目录的末级条目本身不能是符号链接。上级路径分量可以经过符号链接。PathDialect 解析一次根目录、核对其身份，再递归检查已经落盘的目录树。

- 隐藏条目和名称精确为 `.git` 的目录都会被包含。
- 不使用忽略文件、忽略模式或配置选项。
- 目录名和文件名都会检查；绝不打开文件内容。
- 同一目录内的条目元数据检查使用固定并发上限 32；报告顺序仍由字节顺序确定。
- 符号链接只报告，不跟随。
- 其他条目类型报告为 `non-regular-entry`，且不遍历。
- 一次扫描最多接受 100,000 个观察到的条目和 256 个相对路径名称段；超过任一上限都会产生操作错误，而不是不完整报告。
- 每个目录在开始遍历前与子项检查完毕后都会复核身份；扫描器将首次读取的条目类型与 lstat 结果核对，离开目录前再逐一核对名称和类型，允许枚举顺序不同。如果观察到替换、类型变化、新增、删除或重命名，扫描失败，不输出不完整报告。

在非 Windows 系统上，目录项名称以原始字节读取，并且必须通过严格 UTF-8 解码。非法名称以退出码 `2` 失败，标准错误精确为：

```text
pathdialect: directory contains a name that is not valid UTF-8
```

在 Windows 上，名称使用 Node.js 返回的字符串。每个名称都必须通过 `String.prototype.isWellFormed()`，成为良构 Unicode 字符串。失败时退出码为 `2`、标准输出为空，标准错误精确为：

```text
pathdialect: directory contains a name that is not valid Unicode
```

## JSON 报告与排序

每次完整检查都向标准输出写入一个紧凑 JSON 对象，并以 LF 结尾。没有违规的目录树精确输出：

```json
{"profile":"portable-v1","violations":[]}
```

顶层成员顺序固定为 `profile`、`violations`。每个违规项的成员顺序和结构固定为：

```json
{"rule":"non-nfc","paths":["relative/path"]}
```

路径相对于被审计根目录，使用 `/` 分隔，并通过 JSON 字符串转义编码。同一违规项内的路径按原始 UTF-8 字节升序排列。违规项依次按以下条件排序：

1. 第一条路径的原始 UTF-8 字节顺序；
2. ASCII 规则名；
3. 其余路径序列的原始 UTF-8 字节顺序。

冲突违规项包含同一目录中该冲突组的全部路径。八条规则相互独立，因此同一条目可以出现在多个违规项中。

## 退出码与诊断

| 状态 | 含义 |
| ---: | --- |
| `0` | 扫描完成且没有违规，或帮助/版本命令完成。 |
| `1` | 扫描完成并发现一个或多个违规。 |
| `2` | 调用、根目录、编码、I/O、观察到的目录树变化、条目上限或深度上限失败。 |

状态 `2` 时标准输出为空。标准错误只有一行，以 `pathdialect: ` 开头并以 LF 结尾；不会透传上游原始错误文本。扫描失败或未完成时不输出 JSON 报告。

## 安全边界

PathDialect 只读取目录名称和条目元数据。它不读取文件内容、不写文件、不跟随符号链接，也不访问网络。读取目录仍可能使部分系统更新访问时间元数据。

报告会暴露相对路径，而路径名称本身可能敏感；应相应保护日志和 CI 产物。目录身份复核可减少意外并发变化造成的歧义，但不会把本工具变成能够抵御恶意并发文件系统的沙箱，也不提供原子快照。

漏洞报告方式和完整边界见 [SECURITY.md](SECURITY.md)。

## 非目标

PathDialect 不检查或验证：

- 文件内容、哈希、权限、所有权或可执行位；
- 路径总长度；
- Git 历史、索引、暂存状态、忽略规则或 checkout 行为；
- 名称是否能被每一种操作系统、API、文件系统、归档格式、同步服务或应用表示。

它不修复或重命名条目，不接受配置或忽略规则，不模拟真实文件系统，也不保证目录树能够跨平台复制或 checkout。

## 与相关工具的明确边界

[PathRoster](https://github.com/7w0nder5/06-pathroster) 读取普通文件内容、计算 SHA-256，并创建或验证外置完整性清单。PathDialect 不执行这些操作；它读取名称与条目类型，并应用一套可移植性规则。

[git-path-audit](https://github.com/bunta-expert/git-path-audit) 审计 Git 中保存的路径，也支持显式提供的路径记录，并覆盖更广的 Git 与 SARIF 工作流。PathDialect 不检查 Git 元数据，也不接收路径记录流。它遍历一个现存目录树，包含未跟踪项和隐藏项，观察条目类型，并输出一种固定 JSON 报告。两者的若干名称检查有意重叠；PathDialect 不能替代 Git 感知审计。

## 开发验证

```sh
npm test
npm run test:coverage
npm run test:coverage:gate
npm run check
npm run test:package
npm pack --dry-run
```

持续集成包含六个作业：Ubuntu、Windows、macOS 分别使用 Node.js 22.21.0 和 24。仓库采用 [MIT License](LICENSE)，版本记录见 [CHANGELOG.md](CHANGELOG.md)。


---

[全部项目](https://github.com/7w0nder5)　·　[持续集成](https://github.com/7w0nder5/08-pathdialect/actions)
