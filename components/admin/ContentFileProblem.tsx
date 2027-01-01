/** Shown to the team where a course or site would be, while its file is refused (lib/content-file-problem.ts). */
export function ContentFileProblem({ kind, problem }: { kind: "course" | "site"; problem: string }) {
  return (
    <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900" data-content-file-problem>
      <p className="font-semibold">{`This ${kind} can’t be opened by anyone: its content has a mistake.`}</p>
      <p className="mt-1 [overflow-wrap:anywhere]">{problem}</p>
      <p className="mt-1">Correct it in the content repository. The {kind} is back after the next deploy.</p>
    </div>
  );
}
