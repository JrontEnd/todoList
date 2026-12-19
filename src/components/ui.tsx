export function ColorDot({
  color,
  size = 8,
  square = false,
}: {
  color: string;
  size?: number;
  square?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className="inline-block flex-none"
      style={{
        width: size,
        height: size,
        borderRadius: square ? 3 : size / 2,
        background: color,
      }}
    />
  );
}

export function ProgressBar({
  pct,
  color,
  height = 4,
  label,
}: {
  pct: number;
  color: string;
  height?: number;
  label?: string;
}) {
  return (
    <span
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
      className="block overflow-hidden bg-edge-soft"
      style={{ height, borderRadius: height / 2 }}
    >
      <span
        className="block h-full transition-[width] duration-300 motion-reduce:transition-none"
        style={{ width: `${pct}%`, background: color, borderRadius: height / 2 }}
      />
    </span>
  );
}

export function SubtaskCheck({
  done,
  color,
  title,
  onToggle,
}: {
  done: boolean;
  color: string;
  title: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      draggable={false}
      role="checkbox"
      aria-checked={done}
      aria-label={`完成「${title}」`}
      onClick={onToggle}
      className="inline-flex size-6 flex-none items-center justify-center rounded-md border-[1.5px] text-[13px] leading-none text-white"
      style={{
        borderColor: done ? color : "#B8BEC8",
        background: done ? color : "#FFFFFF",
      }}
    >
      {done ? "✓" : ""}
    </button>
  );
}

export function SubtaskText({ done, children }: { done: boolean; children: React.ReactNode }) {
  return (
    <span className={done ? "text-[13px] text-faint line-through" : "text-[13px] text-ink"}>
      {children}
    </span>
  );
}

export function GripVerticalIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
    >
      <circle cx="5.75" cy="3.5" r="1.15" />
      <circle cx="10.25" cy="3.5" r="1.15" />
      <circle cx="5.75" cy="8" r="1.15" />
      <circle cx="10.25" cy="8" r="1.15" />
      <circle cx="5.75" cy="12.5" r="1.15" />
      <circle cx="10.25" cy="12.5" r="1.15" />
    </svg>
  );
}

export function TrashIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 4.25h11" />
      <path d="M6 4.25V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.25" />
      <path d="M4.25 4.25 4.8 12.6a1.25 1.25 0 0 0 1.25 1.15h3.9a1.25 1.25 0 0 0 1.25-1.15l.55-8.35" />
      <path d="M6.75 7v4" />
      <path d="M9.25 7v4" />
    </svg>
  );
}

export function NoteIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 2.25h5.25L12.5 5.5v7.25a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9.5a1 1 0 0 1 1-1Z" />
      <path d="M9.25 2.25V5.5h3.25" />
      <path d="M5.5 8.25h5" />
      <path d="M5.5 10.75h3.5" />
    </svg>
  );
}
