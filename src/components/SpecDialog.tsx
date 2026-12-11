"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { buildProjectPack } from "@/engine";
import { AGENT_TARGET_INFO, AGENT_TARGETS, type AgentTarget } from "@/engine/agentconfig";
import { toSharedPlan } from "./store";
import type { PlanModel } from "./usePlans";
import { copyText, downloadZip } from "./ui";

/**
 * The project pack: the spec, setup, tasks and plan file, plus Claude Code's agents and MCP config
 * when that's the builder, and the files for any other coding agents ticked under "Also set up".
 */
export function SpecDialog({
  model,
  generatedOn,
  stackwiseRoot,
  mcpUrl,
  onClose,
  onToast,
  onSaveImage,
}: {
  model: PlanModel;
  generatedOn: string | null;
  stackwiseRoot: string | undefined;
  /** The running StackWise's MCP address, in the Mac app: exported projects point at it. */
  mcpUrl?: string;
  onClose: () => void;
  onToast: (message: string) => void;
  /** Saves the diagram as a PNG, with the page's background or none. */
  onSaveImage: (transparent: boolean) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [active, setActive] = useState("SPEC.md");
  const [copied, setCopied] = useState(false);
  const open = generatedOn !== null;
  const { plan, index, input, rec } = model;
  // Cursor as the builder starts with Cursor ticked; the rest are the person's choice.
  const [agents, setAgents] = useState<AgentTarget[]>(() => (plan.builderId === "cursor" ? ["cursor"] : []));
  const toggleAgent = (target: AgentTarget) => setAgents((list) => (list.includes(target) ? list.filter((t) => t !== target) : [...list, target]));

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const files = useMemo(
    () =>
      generatedOn
        ? buildProjectPack(
            index,
            input,
            rec.selection,
            {
              appName: plan.appName,
              description: plan.description,
              features: plan.features,
              builderId: plan.builderId,
              generatedOn,
              planId: plan.id,
              plan: toSharedPlan(plan),
            },
            { stackwiseRoot, mcpUrl, agents },
          )
        : [],
    [generatedOn, index, input, rec.selection, plan, stackwiseRoot, mcpUrl, agents],
  );
  const file = files.find((f) => f.name === active) ?? files[0];
  const builder = model.catalog.planning.builders.find((b) => b.id === plan.builderId);
  const folder = (plan.appName.trim() || "my-app").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "my-app";
  const claudeAgents = files.filter((f) => f.name.startsWith(".claude/agents/")).length;

  return (
    <dialog ref={ref} className="mk-modal ws-spec" onClose={onClose}>
      <div className="mk-modal__body mk-stack mk-gap-4">
        <div className="mk-row mk-gap-3">
          <div className="mk-grow mk-stack mk-gap-1">
            <span className="mk-eyebrow">Project files</span>
            <h3>Hand this to {builder?.label ?? "your builder"}</h3>
          </div>
          <button type="button" className="mk-btn mk-btn--ghost mk-sm" onClick={onClose}>
            Close
          </button>
        </div>
        <p className="mk-muted">
          {files.length} files: the spec, setup steps, tasks and the plan
          {claudeAgents ? `, plus ${claudeAgents} Claude Code agents${stackwiseRoot || mcpUrl ? " and StackWise's MCP connection" : ""}` : ""}. Unzip it as your project folder.
          {builder?.format === "claude-md" && !stackwiseRoot && !mcpUrl ? " StackWise's folder couldn't be found, so .mcp.json is left out; see docs/MCP.md to add it." : ""}
        </p>
        <fieldset className="mk-stack mk-gap-1 ws-spec__agents">
          <legend className="mk-label">Also set up</legend>
          <div className="mk-row mk-gap-3 mk-wrap">
            {AGENT_TARGETS.map((target) => (
              <label key={target} className="mk-check">
                <input type="checkbox" checked={agents.includes(target)} onChange={() => toggleAgent(target)} />
                {AGENT_TARGET_INFO[target].name}
              </label>
            ))}
          </div>
          {agents.length > 0 && (
            <span className="mk-hint">
              Each gets StackWise&apos;s loop as instructions{agents.some((t) => AGENT_TARGET_INFO[t].portable) ? "; VS Code and Cursor also get the MCP server" : ""}.
              {agents.some((t) => !AGENT_TARGET_INFO[t].portable) ? " For Roo Code and Codex, run stackwise setup --roo or --codex in the folder for the MCP server." : ""} See docs/AGENTS.md.
            </span>
          )}
        </fieldset>
        <label className="mk-field ws-spec__pick">
          <span className="mk-label">File</span>
          <select
            className="mk-select mk-sm"
            value={file?.name}
            onChange={(e) => {
              setActive(e.target.value);
              setCopied(false);
            }}
          >
            {files.map((f) => (
              <option key={f.name} value={f.name}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        {file && <pre className="mk-code ws-spec__pre">{file.content}</pre>}
        <div className="mk-row mk-gap-3 mk-wrap">
          <button
            type="button"
            className="mk-btn mk-btn--primary mk-sm"
            onClick={() => {
              downloadZip(`${folder}.zip`, folder, files);
              onToast(`Downloaded ${folder}.zip with ${files.length} files.`);
            }}
          >
            Download project (.zip)
          </button>
          <button
            type="button"
            className="mk-btn mk-btn--secondary mk-sm"
            onClick={async () => {
              if (file) setCopied(await copyText(file.content));
            }}
          >
            {copied ? "Copied" : `Copy ${file?.name ?? ""}`}
          </button>
        </div>

        <section className="mk-stack mk-gap-3 ws-local">
          <div className="mk-stack mk-gap-1">
            <span className="mk-eyebrow">Diagram</span>
            <p className="mk-muted">A PNG of the canvas, at full size.</p>
          </div>
          <div className="mk-row mk-gap-2 mk-wrap">
            <button type="button" className="mk-btn mk-btn--secondary mk-sm" onClick={() => onSaveImage(false)}>
              Save as PNG
            </button>
            <button type="button" className="mk-btn mk-btn--ghost mk-sm" onClick={() => onSaveImage(true)}>
              Save as PNG (transparent)
            </button>
          </div>
        </section>
      </div>
    </dialog>
  );
}
