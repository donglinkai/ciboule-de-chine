# 打 Tag 规则

- 标签格式统一为 `vX.Y.Z`（必须带 `v`，例如 `v0.6.0`），只在 `master` 分支且工作区干净时打。
- 打 Tag 前必须把 `package.json` 的 `version` 更新为去掉 `v` 后的同一版本号，并同步更新 `package-lock.json`。推荐用 `npm version X.Y.Z --no-git-tag-version`，它会同时改这两个文件且不会自动创建 Git tag。
- 版本号改动必须先提交，tag 必须指向包含该版本号的那次提交；不允许先打 tag 再补版本改动。
- 推送时同时推送分支和 tag，并核实远端 tag 已存在。

## 操作方式（以 0.6.0 为例）

```bash
npm version 0.6.0 --no-git-tag-version
git add package.json package-lock.json
git commit -m "Bump version to 0.6.0"
git tag v0.6.0
git push origin master
git push origin v0.6.0
git ls-remote --tags origin refs/tags/v0.6.0
```
