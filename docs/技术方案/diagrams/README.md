# 架构图

本目录保存可编辑的 Mermaid `.mmd` 源码和文档直接引用的 `.svg`。SVG 供不支持 Mermaid 的 Markdown 阅读器使用，不能仅修改图片而不同步源码。

| 图 | 范围 | 引用位置 |
| --- | --- | --- |
| `architecture-current` | 已实现的进程、存储与平台调用 | [公共架构](../公共架构.md#3-总体结构) |
| `architecture-target` | modules 业务边界、infrastructure 公共机制与 bootstrap 装配，未实施 | [公共架构](../公共架构.md#3-总体结构) |
| `pr-approval-sequence` | 当前 PR 处理主链路 | [PR 技术方案](../PR审查助理.md#51-已实现主链路时序) |
| `requirements-model` | 拟新增需求实体的逻辑关系 | [需求技术方案](../工作事项跟进助理.md#51-目标逻辑数据模型) |
| `requirements-organize-sequence` | 人工材料的异步整理，未实施 | [需求技术方案](../工作事项跟进助理.md#61-目标整理时序) |
| `requirements-completion-sequence` | 人工完成的独立权限通道，未实施 | [需求技术方案](../工作事项跟进助理.md#73-目标人工完成时序) |

## 维护约定

- Mermaid 采用通用 flowchart、sequenceDiagram 和 erDiagram 语法；本次用隔离安装的 Mermaid 11.12.0 与无用户会话的 headless Chrome 导出、验证，不增加项目业务依赖。
- 修改 `.mmd` 后重新渲染同名 SVG；SVG 头部记录源文件 SHA-256，检查源码与图片是否一致。
- 图形区分当前实现与目标设计，不把模块框误认为独立微服务，不把 pg-boss 误画为独立消息中间件。
- 目标模块图与[目标目录](../公共架构.md#31-推荐目录结构)同步；业务任务由各自 worker 执行，装配层只连接模块与基础设施，不承载请求处理或业务决策。
- 时序图省略与主题无关的读取和展示；具体异常、事务与权限约束以对应技术文档为准。
- 数据模型使用 camelCase 展示实体，省略部分字段与 owner 复合外键；实际拟建表名及约束见需求技术方案，不能直接据图执行 DDL。
