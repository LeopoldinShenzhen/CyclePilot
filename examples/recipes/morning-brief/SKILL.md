---
name: morning-brief
description: 读取指定工作区最近一天的笔记和 Git 变更，生成一份有证据的晨间摘要。
---

# 每日早报

1. 用 `git log --since="24 hours ago" --format="%h %s"` 收集本地提交。目录不是 Git 仓库时跳过这一项。
2. 仅检查当前目录下 `notes/` 过去 24 小时变动的 Markdown，忽略私密文件、隐藏目录和凭据。
3. 写入 `briefs/YYYY-MM-DD.md`，分为已完成、待确认、今天建议。为每项附相对路径或提交编号，按日期覆盖同一文件。
4. 没有材料时报告没有新内容。只在需要当事人决策时发出提问。
