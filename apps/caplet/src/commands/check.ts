import path from "node:path";
import {
  type CapabilitiesLock,
  type Diagnostic,
  LockfileError,
  resolveScopeCapabilities,
  type ScopeRoot,
} from "@caplet/core";
import {
  detectLockDrift,
  readCapabilitiesYml,
  readLockfile,
  snapshotMissingDiagnostics,
} from "@caplet/installer";
import { type ArgsDef, defineCommand } from "citty";
import { claudeJson, printClaude } from "../internal/apply-flow.js";
import { readCwd, readScope } from "../internal/args.js";
import { previewedDiffs } from "../internal/claude-gates.js";
import {
  CLAUDE_UNREADABLE,
  type ClaudeReport,
  pendingCommands,
  previewClaude,
} from "../internal/claude-host-flow.js";
import { runCommandSafely } from "../internal/command.js";
import { buildEmitPlan } from "../internal/emit-plan.js";
import { printJson, readJson } from "../internal/json.js";
import { missingManifest } from "../internal/missing-manifest.js";
import { exitCodeForDiagnostics, printDiagnostics, reporter } from "../internal/output.js";
import { resolveScopeRoots } from "../internal/scopes.js";
import { specToCittyArgs } from "../internal/spec.js";

/** Validates selected scopes and reports lock or output staleness without mutation. */
export const checkCommand = defineCommand({
  meta: {
    name: "check",
    description: "validate manifests and detect stale outputs (CI-friendly)",
  },
  args: specToCittyArgs("check") as ArgsDef,
  async run(context) {
    await runCommandSafely("check", context.args, () => checkScopes(context.args));
  },
});

/**
 * Validates the manifests and capabilities, then reports whether the outputs or Claude's plugin
 * registrations are stale (exit 1),
 * the lock is stale under `--frozen` (exit 3) or anything is invalid (exit 2).
 */
async function checkScopes(args: Record<string, unknown>): Promise<void> {
  const cwd = readCwd(args);
  process.chdir(cwd);
  const scopeRoots = await resolveScopeRoots(readScope(args), cwd);
  const { diagnostics, lockDiagnostics, capabilityCount } = await validateScopes(scopeRoots, cwd);
  const json = readJson(args);
  const out = reporter(args);
  let reported = [...diagnostics, ...lockDiagnostics];
  const finish = (
    code: 0 | 1 | 2 | 3,
    result: string,
    pending: number,
    message: string,
    claude?: ClaudeReport,
  ) => {
    if (json) {
      printJson("check", code === 0, reported, {
        result,
        pending,
        capabilities: capabilityCount,
        scopes: scopeRoots.map((scopeRoot) => scopeRoot.scope),
        ...claudeJson(claude),
      });
    } else {
      printDiagnostics(reported, args);
      if (code === 0 && result !== "clean") out.warn(message);
      else if (code === 0) out.done(message);
      else out.failure(message);
    }
    process.exitCode = code;
  };
  const invalid = exitCodeForDiagnostics(diagnostics, args);
  if (invalid !== 0) {
    finish(invalid === 4 ? 2 : invalid, "invalid", 0, "Validation failed");
    return;
  }
  if (args.frozen === true && lockDiagnostics.some((d) => d.severity !== "info")) {
    finish(3, "lock-stale", 0, "Lockfile is stale - run caplet update and commit the result");
    return;
  }
  const plan = await buildEmitPlan(args);
  // The plan repeats the validation and lock findings above and adds what emitting found,
  // such as a component apply refuses. Frozen lock staleness takes exit 3 above;
  // otherwise lock errors are invalid input just like any other error diagnostic.
  reported = plan.diagnostics;
  const planInvalid = exitCodeForDiagnostics(reported, args);
  if (planInvalid !== 0) {
    finish(2, "invalid", 0, "Validation failed");
    return;
  }
  // Reads Claude's plugin state only when the plan has a Claude plugin root. Without the CLI
  // there is no host to compare with, and check judges the files alone.
  const preview = await previewClaude(plan);
  const claude = preview?.cliMissing === true ? undefined : preview;
  reported = [...plan.diagnostics, ...(claude?.diagnostics ?? [])];
  const hostInvalid = exitCodeForDiagnostics(reported, args);
  if (hostInvalid !== 0) {
    finish(2, "invalid", 0, "Validation failed", claude);
    return;
  }
  const pending = previewedDiffs(plan, claude).length;
  const commands = claude?.scopes.flatMap(pendingCommands).length ?? 0;
  if (pending > 0 || commands > 0) {
    const parts = [
      ...(pending > 0 ? [`${pending} ${pending === 1 ? "file" : "files"}`] : []),
      ...(commands > 0 ? [`${commands} Claude ${commands === 1 ? "command" : "commands"}`] : []),
    ];
    if (!json) printClaude(out, claude, "planned");
    finish(
      1,
      "stale",
      pending,
      `Outputs are stale - ${parts.join(" and ")} pending. Run caplet apply.`,
      claude,
    );
    return;
  }
  const residue = reported.some(
    (diagnostic) =>
      diagnostic.code === "acf.apply.drift" || diagnostic.code === "acf.migration.drifted",
  );
  const [result, message] =
    claude?.unreadable === true
      ? ["host-unreadable", CLAUDE_UNREADABLE]
      : residue
        ? [
            "manual-cleanup",
            "No pending output changes; manual cleanup remains (see drift warnings)",
          ]
        : ["clean", "Validation passed"];
  finish(0, result, 0, message, claude);
  if (!json) {
    out.details([
      ["Capabilities", capabilityCount],
      ["Scopes", scopeRoots.map((scopeRoot) => scopeRoot.scope).join(", ")],
    ]);
  }
}

/**
 * Collects input diagnostics before emission planning; an invalid lock, a missing manifest
 * that still has something installed or a missing locked snapshot skips only its scope.
 */
async function validateScopes(
  scopeRoots: ScopeRoot[],
  cwd: string,
): Promise<{
  diagnostics: Diagnostic[];
  lockDiagnostics: Diagnostic[];
  capabilityCount: number;
}> {
  const diagnostics: Diagnostic[] = [];
  const lockDiagnostics: Diagnostic[] = [];
  let capabilityCount = 0;
  for (const scopeRoot of scopeRoots) {
    const manifest = await readCapabilitiesYml(scopeRoot.manifestPath);
    diagnostics.push(...manifest.diagnostics);
    let lock: CapabilitiesLock | null;
    try {
      const missing = await missingManifest(scopeRoot, cwd);
      if (missing !== undefined) {
        diagnostics.push(missing);
        continue;
      }
      lock = await readLockfile(scopeRoot.lockPath);
    } catch (error) {
      if (!(error instanceof LockfileError)) throw error;
      diagnostics.push(error.diagnostic);
      continue;
    }
    lockDiagnostics.push(
      ...detectLockDrift(manifest.value, lock, path.dirname(scopeRoot.manifestPath)),
    );
    // Snapshots the lock records but that are gone resolve as no capabilities, which would
    // validate nothing and pass; report them and skip resolving the scope.
    const missing: Diagnostic[] = [];
    for (const entry of lock?.entries ?? []) {
      missing.push(...(await snapshotMissingDiagnostics(entry, scopeRoot.capabilitiesDir)));
    }
    if (missing.length > 0) {
      diagnostics.push(...missing);
      continue;
    }
    const resolved = await resolveScopeCapabilities(scopeRoot);
    diagnostics.push(...resolved.diagnostics);
    capabilityCount += resolved.capabilities.length;
    for (const capability of resolved.capabilities) diagnostics.push(...capability.diagnostics);
  }
  return { diagnostics, lockDiagnostics, capabilityCount };
}
