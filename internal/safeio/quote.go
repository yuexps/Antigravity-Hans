package safeio

import "strings"

// ShellQuote 将字符串转换为 POSIX shell 单引号字面量。
func ShellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "'\"'\"'") + "'"
}

// powerShellSingleQuoteReplacer 同时转义 ASCII 单引号及 PowerShell 词法认可的 Unicode 弯单引号。
var powerShellSingleQuoteReplacer = strings.NewReplacer(
	"'", "''",
	"\u2018", "\u2018\u2018",
	"\u2019", "\u2019\u2019",
	"\u201a", "\u201a\u201a",
	"\u201b", "\u201b\u201b",
)

// PowerShellQuote 将字符串转换为 PowerShell 单引号字面量（内部单引号与弯单引号翻倍转义）。
func PowerShellQuote(s string) string {
	return "'" + powerShellSingleQuoteReplacer.Replace(s) + "'"
}
