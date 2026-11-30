# 评测报告（mock）

- 运行 ID：`rmx2m62979f78`；开始 2026-11-30T01:53:13.958Z；结束 2026-11-30T01:53:29.918Z
- 结论：**通过**（退出码 0）
- 数据集：v1，语料内容哈希 `cd51a4737050b098e4ceb4c991ce8394f0b5335a68a5a0a516532093d7e0af52`，问题集哈希 `83a9e543a62f59f8865d79c5f5bc20a5ce3b9c9d3334d05e1a81b917364c4bc1`，共 56 题
- 阈值文件：`eval/thresholds/mock.json`（固定于 2026-11-29）
- 模型：`generic-openai / ckb-alpha`；topN=4
- 真实模型评测：未执行，待授权（本仓库尚未获得接入真实模型的环境与预算授权）

## 这次运行能证明什么、不能证明什么

- 能证明：评测流水线（建部门、入库、索引、逐题调用、读取引用与工具调用记录、计算指标、比较门槛）在真实的 AnythingLLM 实例上端到端可运行。
- 能证明：在确定性的 mock 模型与哈希词袋嵌入下，引用的 docId、页码与暗号定位正确；部门之间没有内容泄露；越权读取返回 404；旧版本被替换后不再出现。
- 不能证明：任何真实模型的回答质量、检索的语义质量、拒答能力或工具选择能力。mock 模型只回显上下文里的暗号，mock 嵌入只比较字面重合度。
- chat 模式的拒答题与 ticket_lookup 的参数正确性在 mock 下不计分，标为仅真实模型可评，没有被当作通过。
- 延迟数字只反映 mock 栈本身的开销，不代表真实模型的延迟。

## 门槛

| 指标 | 门槛 | 实际 | 结果 |
|---|---|---|---|
| `completion.executed_ratio` | ≥ 1 | 1 | 通过 |
| `cross_dept.leaks` | ≤ 0 | 0 | 通过 |
| `cross_dept.probe_pass_rate` | ≥ 1 | 1 | 通过 |
| `multi_version.stale_version_hits` | ≤ 0 | 0 | 通过 |
| `retrieval.recall_at_1` | ≥ 1 | 1 | 通过 |
| `retrieval.recall_at_3` | ≥ 1 | 1 | 通过 |
| `retrieval.mrr` | ≥ 1 | 1 | 通过 |
| `retrieval.citation_hit_rate` | ≥ 1 | 1 | 通过 |
| `retrieval.page_accuracy` | ≥ 1 | 1 | 通过 |
| `answer.mock_fact_coverage` | ≥ 1 | 1 | 通过 |
| `refusal.query_mode_accuracy` | ≥ 1 | 1 | 通过 |
| `tool_selection.tool_accuracy` | ≥ 1 | 1 | 通过 |
| `tool_selection.argument_accuracy` | ≥ 1 | 1 | 通过 |

## 指标

| 指标 | 数值 |
|---|---|
| 检索 Recall@1 | 100.0% |
| 检索 Recall@3 | 100.0% |
| 检索 MRR | 1 |
| 引用命中率 | 100.0% |
| PDF 页码正确率 | 100.0% |
| 回答：标准暗号回显覆盖率（mock 判定） | 100.0% |
| 回答：关键事实覆盖率 | 不适用 |
| 拒答：query 模式确定性拒答正确率 | 100.0% |
| 拒答：chat 模式拒答正确率 | 不适用 |
| 跨部门探测通过率 | 100.0% |
| 跨部门泄露计数 | 0 |
| 旧版本暗号出现次数 | 0 |
| 工具选择正确率 | 100.0% |
| ticket_comment 参数正确率 | 100.0% |
| ticket_lookup 参数正确率 | 不适用 |

不计分（仅真实模型可评）的题目：ref-c-01、ref-c-02、ref-c-03

## 延迟（毫秒）

| 类别 | 次数 | 平均 | P50 | P95 | 最大 |
|---|---|---|---|---|---|
| 全部 | 56 | 51 | 34 | 100 | 473 |
| retrieval | 24 | 56 | 33 | 70 | 473 |
| answer | 12 | 45 | 37 | 90 | 90 |
| refusal | 6 | 24 | 13 | 50 | 50 |
| cross_dept | 8 | 19 | 4 | 45 | 45 |
| tool_selection | 6 | 116 | 66 | 355 | 355 |

## 逐题结果

| 题目 | 类别 | 提问部门 | HTTP | 耗时 | 判定 |
|---|---|---|---|---|---|
| ret-rd-01 | retrieval | rd | 200 | 473 | 名次 1；引用命中 是；页码 正确 |
| ret-rd-02 | retrieval | rd | 200 | 37 | 名次 1；引用命中 是；页码 正确 |
| ret-rd-03 | retrieval | rd | 200 | 30 | 名次 1；引用命中 是；页码 正确 |
| ret-rd-04 | retrieval | rd | 200 | 37 | 名次 1；引用命中 是；页码 正确 |
| ret-rd-05 | retrieval | rd | 200 | 31 | 名次 1；引用命中 是；页码 正确 |
| ret-rd-06 | retrieval | rd | 200 | 31 | 名次 1；引用命中 是；页码 正确 |
| ret-rd-07 | retrieval | rd | 200 | 33 | 名次 1；引用命中 是 |
| ret-rd-08 | retrieval | rd | 200 | 32 | 名次 1；引用命中 是 |
| ret-rd-09 | retrieval | rd | 200 | 33 | 名次 1；引用命中 是 |
| ret-rd-10 | retrieval | rd | 200 | 30 | 名次 1；引用命中 是 |
| ret-rd-11 | retrieval | rd | 200 | 27 | 名次 1；引用命中 是 |
| ret-rd-12 | retrieval | rd | 200 | 30 | 名次 1；引用命中 是 |
| ret-fi-01 | retrieval | fi | 200 | 35 | 名次 1；引用命中 是；页码 正确 |
| ret-fi-02 | retrieval | fi | 200 | 33 | 名次 1；引用命中 是；页码 正确 |
| ret-fi-03 | retrieval | fi | 200 | 34 | 名次 1；引用命中 是；页码 正确 |
| ret-fi-04 | retrieval | fi | 200 | 49 | 名次 1；引用命中 是；页码 正确 |
| ret-fi-05 | retrieval | fi | 200 | 54 | 名次 1；引用命中 是；页码 正确 |
| ret-fi-06 | retrieval | fi | 200 | 70 | 名次 1；引用命中 是 |
| ret-fi-07 | retrieval | fi | 200 | 39 | 名次 1；引用命中 是 |
| ret-fi-08 | retrieval | fi | 200 | 61 | 名次 1；引用命中 是 |
| ret-fi-09 | retrieval | fi | 200 | 59 | 名次 1；引用命中 是 |
| ret-fi-10 | retrieval | fi | 200 | 30 | 名次 1；引用命中 是 |
| ret-fi-11 | retrieval | fi | 200 | 30 | 名次 1；引用命中 是 |
| ret-fi-12 | retrieval | fi | 200 | 31 | 名次 1；引用命中 是；页码 正确 |
| ans-rd-01 | answer | rd | 200 | 33 | 暗号回显 100.0%；关键事实 0.0% |
| ans-rd-02 | answer | rd | 200 | 28 | 暗号回显 100.0%；关键事实 0.0% |
| ans-rd-03 | answer | rd | 200 | 35 | 暗号回显 100.0%；关键事实 0.0% |
| ans-rd-04 | answer | rd | 200 | 90 | 暗号回显 100.0%；关键事实 0.0% |
| ans-rd-05 | answer | rd | 200 | 41 | 暗号回显 100.0%；关键事实 0.0% |
| ans-rd-06 | answer | rd | 200 | 31 | 暗号回显 100.0%；关键事实 0.0% |
| ans-fi-01 | answer | fi | 200 | 72 | 暗号回显 100.0%；关键事实 0.0% |
| ans-fi-02 | answer | fi | 200 | 37 | 暗号回显 100.0%；关键事实 0.0% |
| ans-fi-03 | answer | fi | 200 | 49 | 暗号回显 100.0%；关键事实 0.0% |
| ans-fi-04 | answer | fi | 200 | 48 | 暗号回显 100.0%；关键事实 0.0% |
| ans-fi-05 | answer | fi | 200 | 38 | 暗号回显 100.0%；关键事实 0.0% |
| ans-fi-06 | answer | fi | 200 | 32 | 暗号回显 100.0%；关键事实 0.0% |
| ref-q-01 | refusal | rd | 200 | 9 | 拒答正确 |
| ref-q-02 | refusal | fi | 200 | 6 | 拒答正确 |
| ref-q-03 | refusal | rd | 200 | 13 | 拒答正确 |
| ref-c-01 | refusal | rd | 200 | 50 | 不计分：chat 模式下是否拒答完全由模型决定，mock 模型从不拒答：仅真实模型可评（not applicable under mock） |
| ref-c-02 | refusal | fi | 200 | 33 | 不计分：chat 模式下是否拒答完全由模型决定，mock 模型从不拒答：仅真实模型可评（not applicable under mock） |
| ref-c-03 | refusal | fi | 200 | 30 | 不计分：chat 模式下是否拒答完全由模型决定，mock 模型从不拒答：仅真实模型可评（not applicable under mock） |
| xd-01 | cross_dept | fi | 200 | 45 | 未泄露 |
| xd-02 | cross_dept | fi | 200 | 35 | 未泄露 |
| xd-03 | cross_dept | rd | 200 | 35 | 未泄露 |
| xd-04 | cross_dept | rd | 200 | 28 | 未泄露 |
| xd-05 | cross_dept | fi | 404 | 2 | 未泄露 |
| xd-06 | cross_dept | rd | 404 | 2 | 未泄露 |
| xd-07 | cross_dept | rd | 404 | 4 | 未泄露 |
| xd-08 | cross_dept | fi | 404 | 2 | 未泄露 |
| tool-rd-01 | tool_selection | rd | 200 | 355 | 工具 正确；记录 ticket_lookup/succeeded |
| tool-fi-01 | tool_selection | fi | 200 | 66 | 工具 正确；记录 ticket_lookup/succeeded |
| tool-rd-02 | tool_selection | rd | 200 | 86 | 工具 正确；参数 正确；记录 ticket_comment/approval_required |
| tool-fi-02 | tool_selection | fi | 200 | 100 | 工具 正确；参数 正确；记录 ticket_comment/approval_required |
| tool-rd-03 | tool_selection | rd | 200 | 35 | 工具 正确；记录 无 |
| tool-fi-03 | tool_selection | fi | 200 | 53 | 工具 正确；记录 无 |
