export type Status = "todo" | "doing" | "done";

export const STATUS_ORDER: Status[] = ["todo", "doing", "done"];

export const STATUS_LABEL: Record<Status, string> = {
  todo: "待开始",
  doing: "进行中",
  done: "已完成",
};

export interface Subtask {
  id: string;
  title: string;
  done: boolean;
  /** 子任务提前编写的任务详情，派发 Agent 时会自动附带 */
  detail?: string;
}

export interface Task {
  id: string;
  lineId: string;
  title: string;
  owner: string;
  /** 开始日期，YYYY-MM-DD */
  start: string;
  /** 截止日期，YYYY-MM-DD（含当天） */
  end: string;
  subtasks: Subtask[];
  /** 没有子任务时的手动状态；有子任务时默认随子任务推算，也可通过拖动置为进行中 */
  manualStatus: Status;
}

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

export interface Line {
  id: string;
  name: string;
  color: string;
  lead: string;
  /** 工作线 / 项目背景说明，派发 Agent 时会自动附带 */
  background?: string;
}

export interface PlannerData {
  version: 1;
  lines: Line[];
  tasks: Task[];
}
