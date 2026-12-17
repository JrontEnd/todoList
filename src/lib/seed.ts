import { addDays } from "./dates";
import type { Line, PlannerData, Task } from "./types";

/** 示例数据的起点：设计稿里的「本周」从 2026/12/14 开始。 */
const BASE = "2026-12-14";

export const LINE_COLORS = [
  "#2F5BEA",
  "#C2570C",
  "#0F7D72",
  "#6D44C9",
  "#B4235A",
  "#3F7D20",
  "#8A6D00",
  "#1F6FB2",
];

const LINES: Line[] = [
  { id: "a", name: "产品改版 v3", color: "#2F5BEA", lead: "林悦" },
  { id: "b", name: "数据平台迁移", color: "#C2570C", lead: "周航" },
  { id: "c", name: "团队招聘", color: "#0F7D72", lead: "我" },
  { id: "d", name: "2027 Q1 规划", color: "#6D44C9", lead: "我" },
];

type SeedRow = [
  id: number,
  lineId: string,
  title: string,
  owner: string,
  startOffset: number,
  endOffset: number,
  subtasks: [string, boolean][],
];

const ROWS: SeedRow[] = [
  [1, "a", "信息架构梳理", "林悦", 0, 6, [["竞品走查", true], ["用户旅程图", true], ["导航结构定稿", true]]],
  [2, "a", "首页高保真设计", "林悦", 4, 18, [["视觉方向两版", true], ["组件对齐设计系统", true], ["移动端适配", false], ["交互标注", false]]],
  [3, "a", "设计走查与验收", "我", 18, 30, [["走查清单", false], ["问题回归", false]]],
  [4, "b", "存量数据盘点", "周航", 0, 8, [["表清单导出", true], ["冷热数据分级", true]]],
  [5, "b", "双写方案落地", "周航", 6, 24, [["写入链路改造", true], ["对账脚本", false], ["回滚预案", false]]],
  [6, "b", "灰度切流", "阿杰", 24, 40, [["10% 流量", false], ["50% 流量", false], ["全量 + 下线旧库", false]]],
  [7, "c", "前端岗位 JD", "我", 0, 3, [["和 HR 对齐级别", true], ["发布渠道", true]]],
  [8, "c", "简历筛选", "我", 3, 20, [["首轮 30 份", true], ["技术初筛", false]]],
  [9, "c", "面试安排", "阿杰", 14, 34, []],
  [10, "d", "年度复盘", "我", 1, 12, [["数据回看", true], ["团队 1:1", false], ["复盘文档", false]]],
  [11, "d", "Q1 OKR 草案", "我", 10, 24, [["拆目标", false], ["对齐上级", false]]],
  [12, "d", "预算申请", "Mia", 20, 32, []],
  [13, "b", "监控告警迁移", "阿杰", 28, 36, [["告警规则盘点", false], ["新库看板", false]]],
  [14, "b", "旧库只读归档", "周航", 40, 48, []],
  [15, "b", "接入文档更新", "阿杰", 34, 42, []],
  [16, "b", "下游团队迁移通知", "周航", 22, 26, []],
  [17, "d", "Q1 节奏会排期", "我", 26, 30, []],
  [18, "d", "团队技能地图", "Mia", 36, 50, []],
];

export const DEFAULT_SELECTED_ID = "t2";

export function createSeed(): PlannerData {
  const tasks: Task[] = ROWS.map(([id, lineId, title, owner, s, e, subs]) => ({
    id: `t${id}`,
    lineId,
    title,
    owner,
    start: addDays(BASE, s),
    end: addDays(BASE, e),
    subtasks: subs.map(([subTitle, done], i) => ({
      id: `t${id}-s${i + 1}`,
      title: subTitle,
      done,
    })),
    manualStatus: "todo",
  }));
  return { version: 1, lines: LINES.map((l) => ({ ...l })), tasks };
}
