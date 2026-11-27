"""生成演示知识库文档与清单（demo/docs/）。

每份文档都含有唯一的"暗号"标记（形如 RD-7731），测试用它判断哪些内容进入了检索结果、
模型上下文和引用；PDF 中每个标记所在的页码写入 manifest.json，供页码定位测试使用。

运行（在 devbox 中）：
  env/bin/dx /opt/ckb-py/bin/python demo/make-docs.py
输出是确定性的（reportlab invariant 模式），重复运行不会产生 git 差异。
"""

import json
import os
import sys

from reportlab import rl_config
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer

rl_config.invariant = 1  # 固定时间戳与文档 ID，保证输出可重复

FONT_PATH = "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc"
OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "docs")

# 每份文档：部门、仓库内文件名、上传时使用的标题（即 AnythingLLM 中的文件名）、是否在播种时导入、内容。
# PDF 的内容按页给出；TXT 的内容是整段文本。标记写在 markers 中并校验确实出现在对应页。
DOCUMENTS = [
    {
        "id": "rd-oncall",
        "department": "rd",
        "file": "rd-oncall-handbook.pdf",
        "title": "研发部值班手册.pdf",
        "seed": True,
        "pages": [
            (
                "第一章 值班范围与职责",
                [
                    "本手册适用于研发部全体后端、前端、移动端与平台工程师，以及在值班周期内被临时借调到研发部的测试工程师。"
                    "值班周期为每周一上午十点至下周一上午十点，由排班系统按小组轮换生成；任何调班需提前两个工作日在排班系统中提交，"
                    "并获得双方组长确认后方可生效。",
                    "值班工程师负责处理线上告警、响应业务方的紧急工单、协调发布窗口内的回滚决策，并在必要时联系相关服务的负责人。"
                    "非工作时间的告警需在十五分钟内确认，三十分钟内给出初步判断，并在值班群中同步进展；如果判断需要更多人手，"
                    "应按第三章的升级流程处理，而不是独自长时间排查。",
                    "值班期间产生的所有处理记录都应写入事件跟踪系统，包括告警来源、影响范围、处理步骤、最终结论与后续改进项。"
                    "记录应在事件关闭后两小时内补全，复杂事件可以先写摘要，再在复盘时补充细节。没有记录的处理动作在复盘时视为未发生。",
                    "为保证响应速度，值班工程师在值班周期内应保持手机畅通，笔记本电脑随身携带，并确认能够通过跳板机访问生产环境的只读监控面板。"
                    "出差或参加长时间会议前，应提前在值班群中说明并指定临时代理人，代理人须是同组且具备相同权限的工程师。",
                    "值班工程师有权在紧急情况下暂停非紧急发布、临时调高限流阈值或关闭非核心功能开关，但所有操作都必须在事件跟踪系统中留痕，"
                    "并在恢复后十二小时内撤销临时调整，或者转为正式变更。涉及数据修复的操作必须由两名工程师共同确认后执行。",
                    "每季度末，平台组会根据事件跟踪系统中的数据统计各小组的告警数量、平均确认时间和平均恢复时间，并在研发部例会上通报。"
                    "连续两个季度平均确认时间超过二十分钟的小组，需要提交改进计划，说明告警降噪、排班调整或工具改进的具体措施。",
                    "新加入研发部的工程师在第一次值班前，需要完成值班培训课程，并跟随一名有经验的同事完成至少一轮影子值班。"
                    "影子值班期间不承担独立处理责任，但需要参与每一次告警的确认和处理，并在结束时提交一份不少于五百字的值班体会。",
                ],
            ),
            (
                "第二章 值班交接",
                [
                    "每周一上午十点举行值班交接会，上一轮值班人与新任值班人必须同时参加。交接时双方需逐项核对未关闭告警、进行中的发布、"
                    "临时调整的限流与开关配置，以及业务方尚未答复的紧急工单，并在交接记录中逐条签字确认。",
                    "交接完成后，新任值班人需在值班群中回复本周值班交接口令 RD-7731，表示已正式接管。未回复交接口令前，"
                    "上一轮值班人仍需承担值班职责，不得以交接会已结束为由拒绝处理告警。",
                    "交接口令每季度由平台组更新一次，仅限研发部内部使用，不得写入工单正文、对外邮件或公开的文档。"
                    "如发现交接口令外泄，应立即通知平台组轮换口令，并检查近期的交接记录，确认是否有人冒用口令接管值班。",
                    "交接记录需要说明每一项遗留事项的当前状态、下一步动作和预计完成时间。对于需要跨周跟进的事项，上一轮值班人应在交接后"
                    "继续作为联系人，直到事项关闭或明确转交给对应服务的负责人为止。",
                    "交接清单模板位于研发部知识库的模板目录，包含告警看板链接、发布日历、常用排障脚本说明和各服务负责人的联系方式。"
                    "模板每季度随交接口令一起复核一次，过期的链接和已经离职人员的联系方式需要及时更新。",
                    "如果交接会因节假日或重大发布顺延，排班系统会自动延长上一轮值班人的值班周期，直到交接完成。顺延超过二十四小时的，"
                    "需要由组长在值班群中说明原因，并在事件跟踪系统中补记一条交接延迟的记录。",
                    "远程参加交接会的工程师需要开启摄像头，并在会议结束前在交接记录中完成电子签名。交接记录在会后统一归档，"
                    "保存期限为两年，供复盘和审计时查阅。",
                ],
            ),
            (
                "第三章 故障升级流程",
                [
                    "一级故障指核心链路不可用或出现数据错误，值班工程师需在确认后五分钟内电话升级至值班经理，并拉起故障会议。"
                    "二级故障指部分功能降级，在三十分钟内仍未恢复时升级；三级故障由值班工程师独立处理，并在日报中说明。",
                    "升级时请拨打研发应急热线，并报出故障升级编号 RD-7733，以便值班经理快速定位本手册中的流程。"
                    "值班经理接到电话后，需在十分钟内确认是否需要通知业务负责人和客服团队，并指定一名故障指挥。",
                    "故障指挥负责统一对外口径、分配排查任务、记录关键时间点，并决定是否回滚最近的发布。故障会议期间，"
                    "非指挥人员不得在业务群中直接发布结论，所有对外同步都由指挥确认后统一发出。",
                    "故障处理中需要临时扩容、切换数据库主备或调整网关路由时，必须由指挥口头确认并在事件跟踪系统中记录操作人和操作时间。"
                    "涉及客户数据的修复，需要额外通知数据安全负责人，并在修复后保留修复脚本和执行日志。",
                    "故障恢复后四十八小时内需完成复盘文档。复盘需包含时间线、根因、影响评估和改进措施，改进措施需要指定负责人和截止日期，"
                    "并在研发部周会上逐项跟踪，直到全部关闭。",
                    "复盘文档采用不追责的写法，重点描述系统和流程上的问题，而不是个人失误。复盘会议邀请故障涉及的全部服务负责人参加，"
                    "会议结论需要在三个工作日内同步给业务方。",
                    "全年发生两次以上一级故障的服务，需要在下一季度规划中安排专项治理，包括增加监控覆盖、补充压测和梳理依赖关系。"
                    "专项治理的进展由平台组每月汇总，在研发部例会上通报。",
                ],
            ),
        ],
        "markers": {"RD-7731": 2, "RD-7733": 3},
    },
    {
        "id": "rd-api-v1",
        "department": "rd",
        "file": "rd-api-spec-v1.txt",
        "title": "接口规范.txt",
        "seed": True,
        "text": (
            "研发部接口规范（第一版）\n\n"
            "一、所有对外接口使用 HTTPS，路径统一以 /api/v1 开头，资源名使用复数名词。\n"
            "二、请求与响应体使用 JSON，字段命名采用小驼峰；时间字段使用 ISO 8601 格式并带时区。\n"
            "三、错误响应统一返回 code、message 两个字段，HTTP 状态码与错误类型一一对应。\n"
            "四、分页参数使用 page 与 pageSize，默认每页二十条，最大不超过一百条。\n"
            "五、本版本规范编号 RDV1-1001，自发布之日起生效，旧接口需在两个迭代内完成改造。\n"
        ),
        "markers": {"RDV1-1001": None},
    },
    {
        "id": "rd-api-v2",
        "department": "rd",
        "file": "rd-api-spec-v2.txt",
        "title": "接口规范.txt",
        "seed": False,  # 用于"更新文档"场景：替换 rd-api-v1
        "text": (
            "研发部接口规范（第二版）\n\n"
            "一、所有对外接口使用 HTTPS，路径统一以 /api/v2 开头，资源名使用复数名词。\n"
            "二、请求与响应体使用 JSON，字段命名采用小驼峰；时间字段统一使用 UTC 毫秒时间戳。\n"
            "三、错误响应返回 code、message、traceId 三个字段，traceId 用于跨服务排查。\n"
            "四、分页改为游标分页，参数为 cursor 与 limit，limit 最大不超过五十条。\n"
            "五、本版本规范编号 RDV2-2002，替代第一版规范，第一版自本版发布起废止。\n"
        ),
        "markers": {"RDV2-2002": None},
    },
    {
        "id": "fin-reimburse",
        "department": "finance",
        "file": "fin-reimbursement-policy.pdf",
        "title": "财务报销制度.pdf",
        "seed": True,
        "pages": [
            (
                "第一章 总则",
                [
                    "为规范公司费用报销管理，提高资金使用效率，依据公司财务管理办法制定本制度。本制度适用于公司全体正式员工、"
                    "试用期员工及经批准的外部顾问，各子公司可以在本制度的基础上制定更严格的实施细则。",
                    "报销遵循真实、合规、及时的原则。员工应在费用发生后三十日内提交报销申请，跨年度费用须在次年一月十五日前完成提交，"
                    "逾期提交的申请需要部门负责人书面说明原因，并经财务部复核后方可处理。",
                    "所有报销申请须附合规发票或电子凭证，发票抬头与税号须与公司登记信息一致。增值税专用发票需在开票之日起"
                    "一百八十日内完成认证，过期未认证造成的税款损失由经办人承担。",
                    "报销金额在五千元以下的，由部门负责人审批；五千元至两万元之间的，增加财务经理审批；两万元以上的，"
                    "还需要分管副总裁审批。审批人不得审批本人发生的费用，此类申请自动上升一级。",
                    "员工应如实填写费用的发生时间、地点、事由和参与人员。招待费用需列明被招待单位和人数，人均标准超过三百元的，"
                    "需要事先填写招待申请单。会议费用需附会议通知、签到表和费用明细。",
                    "财务部每季度对报销单进行抽查，抽查比例不低于百分之十。发现虚假报销的，除追回款项外，还将按照公司员工手册"
                    "给予相应处分；情节严重的，移交司法机关处理。",
                    "本制度由财务部负责解释，自发布之日起施行。原有制度中与本制度不一致的条款，以本制度为准。",
                ],
            ),
            (
                "第二章 差旅报销标准",
                [
                    "出差须事先在办公系统中提交出差申请，写明出差事由、行程和预计费用，经部门负责人审批后方可预订交通与住宿。"
                    "未经审批的出差费用原则上不予报销，紧急出差可以在出发后两个工作日内补办申请。",
                    "差旅补贴按自然日计算，每日一百二十元，包含餐费与市内交通。本年度差旅报销审批编号 FIN-4402，"
                    "提交差旅报销单时须在备注中填写该编号，缺少编号的报销单将被退回。",
                    "一线城市住宿标准为每晚八百元以内，其他城市为每晚五百元以内，超标部分需要事前审批。两名同性别员工同行时，"
                    "原则上合住一间标准间，确需分住的，按单人标准的百分之八十分别计算。",
                    "城市间交通原则上乘坐高铁二等座或经济舱，单程超过六小时的可以乘坐一等座。特殊情况需要在出差申请中注明，"
                    "并附订票记录。因个人原因改签或退票产生的费用由个人承担。",
                    "出差期间的市内交通已包含在差旅补贴中，不再另行报销。前往机场或火车站的交通费用可以凭票据据实报销，"
                    "夜间二十二点以后的出租车费用需要在报销单中注明事由。",
                    "财务部每月五日、二十日集中付款，审批通过后的报销款将在最近一个付款日发放到员工的工资卡。"
                    "因审批环节退回而延误付款的，员工可以通过办公系统查看退回原因并重新提交。",
                    "出差结束后五个工作日内须提交出差报告，说明出差成果和后续安排。出差报告作为差旅报销的必要附件，"
                    "未提交出差报告的，差旅报销单不予审批。",
                ],
            ),
        ],
        "markers": {"FIN-4402": 2},
    },
    {
        "id": "fin-budget",
        "department": "finance",
        "file": "fin-budget-guide.txt",
        "title": "预算编制说明.txt",
        "seed": True,
        "text": (
            "财务部年度预算编制说明\n\n"
            "一、各部门须在十月三十一日前提交下一年度预算草案，包括人力、采购、差旅和项目四类。\n"
            "二、预算草案按季度拆分，季度间调剂超过百分之十五须重新审批。\n"
            "三、资本性支出单项超过五十万元的，须附可行性分析与回收期测算。\n"
            "四、本年度预算编制口令 FIN-5503，仅用于预算系统内部校验，请勿外传。\n"
        ),
        "markers": {"FIN-5503": None},
    },
]


def build_pdf(doc, path):
    pdfmetrics.registerFont(TTFont("WQY", FONT_PATH, subfontIndex=0))
    title_style = ParagraphStyle("title", fontName="WQY", fontSize=16, leading=24, spaceAfter=8 * mm)
    body_style = ParagraphStyle(
        "body", fontName="WQY", fontSize=11, leading=18, wordWrap="CJK", spaceAfter=4 * mm
    )
    story = []
    for index, (heading, paragraphs) in enumerate(doc["pages"]):
        if index > 0:
            story.append(PageBreak())
        story.append(Paragraph(heading, title_style))
        story.append(Spacer(1, 2 * mm))
        for para in paragraphs:
            story.append(Paragraph(para, body_style))
    template = SimpleDocTemplate(
        path,
        pagesize=A4,
        leftMargin=20 * mm,
        rightMargin=20 * mm,
        topMargin=20 * mm,
        bottomMargin=20 * mm,
        title=doc["title"],
        author="ckb demo",
    )
    template.build(story)


# 上游默认 chunk 为 1000 字。切分器先按页间的空行切开，再把相邻的短片段合并到不超过 1000 字：
# 只要相邻两页合计超过 1000 字，每页就单独成为一个 chunk（超过 1000 字的页会在页内再拆分），
# 因此不会出现跨页 chunk，引用的页码就是暗号所在页。这里留出余量，要求相邻两页合计不少于 MIN_PAIR_CHARS。
MIN_PAIR_CHARS = 1100


def check_markers(doc):
    """标记必须出现在声明的页（PDF）或正文（TXT）中，且每个标记只出现一次；PDF 相邻两页合计不少于 MIN_PAIR_CHARS。"""
    if "pages" in doc:
        lengths = [len(heading + "".join(paragraphs)) for heading, paragraphs in doc["pages"]]
        for i in range(len(lengths) - 1):
            if lengths[i] + lengths[i + 1] < MIN_PAIR_CHARS:
                sys.exit(f"{doc['id']}: 第 {i + 1}、{i + 2} 页合计只有 {lengths[i] + lengths[i + 1]} 字，可能被合并成跨页 chunk")
        for marker, page in doc["markers"].items():
            hits = [i + 1 for i, (h, ps) in enumerate(doc["pages"]) if marker in h + "".join(ps)]
            if hits != [page]:
                sys.exit(f"{doc['id']}: 标记 {marker} 应只出现在第 {page} 页，实际 {hits}")
    else:
        for marker in doc["markers"]:
            if doc["text"].count(marker) != 1:
                sys.exit(f"{doc['id']}: 标记 {marker} 应在正文中出现一次")


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    manifest = []
    for doc in DOCUMENTS:
        check_markers(doc)
        path = os.path.join(OUT_DIR, doc["file"])
        if "pages" in doc:
            build_pdf(doc, path)
            kind = "pdf"
        else:
            with open(path, "w", encoding="utf-8") as f:
                f.write(doc["text"])
            kind = "txt"
        manifest.append(
            {
                "id": doc["id"],
                "department": doc["department"],
                "file": doc["file"],
                "title": doc["title"],
                "kind": kind,
                "seed": doc["seed"],
                "pages": len(doc["pages"]) if kind == "pdf" else None,
                "markers": doc["markers"],
            }
        )
        print(f"已生成 demo/docs/{doc['file']}")
    with open(os.path.join(OUT_DIR, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump({"documents": manifest}, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print("已生成 demo/docs/manifest.json")


if __name__ == "__main__":
    main()
