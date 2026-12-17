"use client";

import { useState } from "react";
import { plannerActions } from "@/lib/store";

export function AddLineForm({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState("");
  const [lead, setLead] = useState("我");

  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const trimmed = name.trim();
        if (!trimmed) return;
        plannerActions.addLine(trimmed, lead.trim() || "我");
        onDone();
      }}
    >
      <label className="flex flex-col gap-1 text-xs text-muted">
        工作线名称
        <input
          autoFocus
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="比如：官网改版"
          className="min-h-10 w-56 rounded-lg border border-[#D5D9E0] px-3 text-[13px] text-ink"
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted">
        负责人
        <input
          value={lead}
          onChange={(e) => setLead(e.target.value)}
          className="min-h-10 w-32 rounded-lg border border-[#D5D9E0] px-3 text-[13px] text-ink"
        />
      </label>
      <button
        type="submit"
        className="min-h-10 rounded-lg bg-ink px-3.5 text-[13px] font-semibold text-white"
      >
        添加
      </button>
      <button
        type="button"
        onClick={onDone}
        className="min-h-10 rounded-lg px-3 text-[13px] text-muted hover:bg-panel"
      >
        取消
      </button>
    </form>
  );
}
