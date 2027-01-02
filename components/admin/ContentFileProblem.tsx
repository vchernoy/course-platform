/** What the team sees about a mistake in its content: what it means for visitors, what is wrong, and what to do. */
function ProblemBox({ effect, problems, back }: { effect: string; problems: readonly string[]; back: string }) {
  return (
    <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900" data-content-file-problem>
      <p className="font-semibold">{effect}</p>
      {problems.map((problem) => (
        <p key={problem} className="mt-1 [overflow-wrap:anywhere]">
          {problem}
        </p>
      ))}
      <p className="mt-1">Correct it in the content repository. {back} after the next deploy.</p>
    </div>
  );
}

/** Shown where a course or site would be, while its file is refused (lib/content-file-problem.ts). */
export function ContentFileProblem({ kind, problem }: { kind: "course" | "site"; problem: string }) {
  return <ProblemBox effect={`This ${kind} can’t be opened by anyone: its content has a mistake.`} problems={[problem]} back={`The ${kind} is back`} />;
}

/** Shown on a course's pages, while its videos.yaml or resources.yaml has a mistake (lib/offering-registries.ts); nothing without one. */
export function RegistryProblems({ problems }: { problems: readonly string[] }) {
  if (!problems.length) return null;
  return <ProblemBox effect="No lesson of this course can be opened by students: its content has a mistake." problems={problems} back="The lessons are back" />;
}
