# GitHub Token 创建与更换

- 适用字段：`config/integrations.local.json` 中的 `github.auth.token`
- 更新日期：2026-11-24
- 适用场景：PR 审查助理查询 PR、读取 review 并提交 Approve
- 安全边界：令牌等同于创建它的 GitHub 账号在授权范围内的操作权限，只保存在本机配置中

本文按 GitHub 当前网页入口编写，页面标签可能为英文。不同组织的令牌策略、审批和权限可能不同，以组织管理员设置为准。

## 1. 开始前先确认三件事

### 1.1 使用真正执行 Approve 的账号

使用哪个 GitHub 账号创建令牌，PR 就会以哪个账号的身份被查询和批准。不要使用只负责查看代码、但不应提交 Approve 的账号。

GitHub 不允许账号批准自己创建的 PR。因此，如果目标 PR 由当前账号创建，即使令牌权限正确，助理也会跳过该 PR。

### 1.2 确认目标仓库的真实路径

从飞书消息中复制 PR 链接，确认其格式：

```text
https://github.com/owner/repo/pull/123
```

真正需要授权的是 `owner/repo`，不是自己名下的同名 fork，也不是 PR 编号所在的网页域名之外的其他地址。

### 1.3 确认当前配置

在项目根目录检查配置文件是否存在：

```bash
test -f config/integrations.local.json && echo "配置文件存在"
```

不存在时先初始化：

```bash
npm run config:init
```

如果使用自定义配置路径，后续命令需要设置同一个 `HOU_GE_CONFIG`：

```bash
export HOU_GE_CONFIG=/绝对路径/integrations.local.json
```

## 2. 选择令牌类型

建议优先使用 Fine-grained personal access token。只有细粒度令牌无法覆盖目标仓库时，才使用 Classic personal access token。

| 目标仓库和账号关系 | 建议类型 | 关键权限 |
| --- | --- | --- |
| 自己名下的仓库 | Fine-grained PAT | 选中目标仓库；`Pull requests: Read and write` |
| 目标组织允许细粒度令牌，自己是组织成员 | Fine-grained PAT | Resource owner 选择该组织；选中目标仓库；`Pull requests: Read and write` |
| 以协作者身份访问其他个人账号的私有仓库 | Classic PAT | `repo` |
| 以 outside collaborator 身份访问组织私有仓库 | Classic PAT | `repo` |
| 只处理公开仓库 | Fine-grained PAT | 选中目标仓库；`Pull requests: Read and write` |
| 只需读取公开仓库，Classic 因组织策略无法使用细粒度 | Classic PAT | `public_repo` |

注意：

- Fine-grained PAT 只属于一个 Resource owner。个人账号令牌不能选择其他个人账号的仓库；组织仓库需要把 Resource owner 选成对应组织。
- 一个细粒度令牌不能同时覆盖多个组织。本项目当前只配置一个 `github.auth.token`，目标跨多个组织时需要先拆分或扩展凭据方案，不能假设一个令牌覆盖全部仓库。
- 这里设置的是 GitHub 令牌自身的权限。项目中的 `github.repositories` 只是业务过滤，不能扩大令牌权限。
- 目标组织可能要求管理员批准细粒度令牌，或限制 Classic PAT。创建成功不等于组织授权已经完成。

## 3. 创建 Fine-grained PAT

入口：

```text
GitHub → 右上角头像 → Settings → Developer settings
→ Personal access tokens → Fine-grained tokens
→ Generate new token
```

也可以直接打开：

<https://github.com/settings/tokens?type=beta>

按以下顺序填写：

1. **Token name**：填写可识别的用途，例如 `hou-ge-pr-assistant`。
2. **Expiration**：选择明确的有效期。建议 30～90 天，并记录到期日；组织策略可能限制最长有效期。
3. **Resource owner**：
   - 个人仓库选择自己的账号。
   - 组织仓库选择目标组织。若目标组织不在列表中，先确认自己是否为组织成员，以及组织是否启用细粒度 PAT。
4. **Repository access**：首次配置选择 **Only select repositories**，只勾选实际允许助理处理的仓库。
5. **Permissions → Repository permissions → Pull requests**：设置为 **Read and write**。
6. 不需要授予仓库管理、合并、发布或删除仓库权限。
7. 点击 **Generate token**。
8. 复制生成的完整令牌，立即填入本地配置文件。页面离开后通常无法再次查看完整值。

如果组织页面显示 **Pending approval**，需要等待组织管理员批准。批准前令牌不能访问组织仓库。

## 4. 创建 Classic PAT

只有 Fine-grained PAT 不适用时才使用 Classic PAT。入口：

```text
GitHub → 右上角头像 → Settings → Developer settings
→ Personal access tokens → Tokens (classic)
→ Generate new token → Generate new token (classic)
```

也可以直接打开：

<https://github.com/settings/tokens/new>

按以下顺序填写：

1. 填写用途名称，例如 `hou-ge-pr-assistant`。
2. 选择有效期，并记录到期日。
3. 私有仓库勾选 **`repo`**；仅处理公开仓库时可使用 **`public_repo`**。
4. 点击 **Generate token** 并立即复制完整令牌。

`repo` 是范围较宽的权限，包含私有仓库的读写能力。不要额外勾选 `admin:*`、`workflow`、`delete_repo` 等本助理不需要的权限。

目标组织启用 SAML SSO 时，生成令牌后还要在组织令牌设置中完成 **Configure SSO → Authorize**。未完成 SSO 授权时，身份查询或仓库读取可能失败。

## 5. 把令牌写入本地配置

打开 `config/integrations.local.json`，只替换 `github.auth.token` 的值，不要用示例覆盖整个文件：

```json
{
  "github": {
    "apiBaseUrl": "https://api.github.com",
    "auth": {
      "mode": "token",
      "token": "粘贴刚生成的完整令牌"
    },
    "repositories": ["owner/repo"],
    "syncIntervalSeconds": 60
  }
}
```

填写要求：

- 令牌必须完整复制，不能只复制前缀或部分字符。
- `github.auth.mode` 保持 `"token"`。
- `github.repositories` 应包含实际目标仓库，例如 `["owner/repo"]`。
- 不要增加引号中不存在的空格或换行。
- 真实令牌不要写入 `README.md`、示例配置、测试、文档、聊天或提交记录。
- 不要通过命令行参数传递令牌，避免终端历史和进程列表留下明文。

建议确认本地配置权限：

```bash
chmod 600 config/integrations.local.json
```

如果令牌曾经被提交、发到聊天、写入日志或截图中，不要继续使用；立即到 GitHub 撤销旧令牌并生成新令牌。

## 6. 验证令牌

先确认使用的是 Node.js 24，然后在项目根目录运行：

```bash
node --version
npm run doctor
```

重点检查输出：

```text
Database OK
GitHub identity: 正确的 GitHub 账号名
Read-only checks passed. No PR was approved.
```

`GitHub identity` 应是希望执行 Approve 的账号。doctor 只做读取检查，不会提交 Approve，也不能单独证明目标 PR 一定可以批准。

如果 doctor 在 GitHub 身份检查之后才因飞书失败，说明 GitHub token 身份查询已经通过，但仍需处理飞书问题。

### 6.1 重启 worker

已经使用 macOS LaunchAgent 托管 worker 时，停止并重新启动，让新配置进入新进程：

```bash
npm run worker:restart
npm run worker:status
```

如果当前通过 `npm run start:worker` 在前台运行，在该终端按 `Ctrl+C`，再用原来的审批/通知开关重新启动。不要为了修复 token 擅自把 dry-run 切换成真实批准。

随后检查状态和日志：

```bash
npm run worker:status
npm run worker:logs
```

状态应显示 worker 已就绪、心跳持续更新，日志不再反复出现 `GitHub HTTP 401 GET /user`。

## 7. 更换或续期令牌

推荐先创建新令牌并验证，再撤销旧令牌，避免服务中断：

1. 按本文创建新的 Fine-grained 或 Classic PAT。
2. 替换本地配置中的 `github.auth.token`。
3. 运行 `npm run doctor`，确认 `GitHub identity` 正确。
4. 重启 worker，确认状态和日志正常。
5. 最后在 GitHub 令牌列表中撤销旧令牌。

GitHub 不会再次显示已生成令牌的完整值。如果完整令牌丢失，无法找回，只能生成新令牌并替换配置。

建议在到期前一周处理续期。组织限制令牌最长有效期时，以组织策略为准。

## 8. 常见问题

| 现象 | 常见原因 | 处理 |
| --- | --- | --- |
| `GitHub HTTP 401 GET /user` | 令牌为空、复制不完整、已过期、已撤销或不是 GitHub PAT | 重新生成并写入完整令牌，运行 `npm run doctor` |
| `GitHub HTTP 403` | 无仓库权限、组织未批准、SSO 未授权、权限不足或触发限流 | 检查组织审批、SSO、`Pull requests` 权限，稍后重试 |
| `GitHub HTTP 404` | 仓库不在令牌范围、账号无访问权、仓库路径错误，或目标私有仓库不可见 | 核对 `owner/repo`，检查 Resource owner 和仓库选择 |
| doctor 显示错误的 `GitHub identity` | 令牌由其他账号创建 | 用真正执行 Approve 的账号重新创建令牌 |
| 创建了令牌但仍无法访问组织仓库 | 细粒度令牌的 Resource owner 选成了个人账号，或组织审批未完成 | 重新选择目标组织并等待管理员批准 |
| 令牌有效但无法批准自己的 PR | GitHub 不允许自批准 | 使用其他有权限的账号执行批准 |
| 更换令牌后 worker 仍报旧错误 | worker 尚未重启，或 `HOU_GE_CONFIG` 指向其他文件 | 确认配置路径一致，重启 worker 并查看日志 |
| 一个令牌无法覆盖所有目标仓库 | 细粒度令牌只绑定一个 Resource owner，或未选择全部仓库 | 缩小目标范围；跨组织需求需另行设计多凭据方案 |

排查时不要打印或粘贴完整 token。需要确认文档内容时，只查看配置中该字段是否非空，不要把值输出到终端或聊天。

## 9. 官方参考

- [GitHub：管理个人访问令牌](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)
- [GitHub：细粒度个人访问令牌权限](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens)
- [GitHub：创建 Pull request review 的 API](https://docs.github.com/en/rest/pulls/reviews#create-a-review-for-a-pull-request)
- [GitHub：SAML SSO 与个人访问令牌授权](https://docs.github.com/en/enterprise-cloud@latest/authentication/authenticating-with-saml-single-sign-on/authorizing-a-personal-access-token-for-use-with-saml-single-sign-on)
