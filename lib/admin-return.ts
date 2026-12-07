import { redirect } from "next/navigation";

/**
 * Where an admin form goes back to after saving: the Enrollments page section it came from (as
 * before), or, for forms in the Students table's actions panel (hidden `return=students`), the
 * Students page with the same filters (hidden `view`, the table's query) and the result. Only the
 * table's own filter keys are kept from `view`, and the path is fixed, so a form can't send the
 * admin anywhere else.
 */
const VIEW_KEYS = new Set(["course", "via", "status", "has", "q"]);

export function adminReturnUrl(formData: FormData, slug: string, result: Record<string, string | undefined>, section: string): string {
  const params = new URLSearchParams();
  const toStudents = formData.get("return") === "students";
  if (toStudents) {
    const view = new URLSearchParams(String(formData.get("view") ?? "").replace(/^\?/, ""));
    for (const [k, v] of view) if (VIEW_KEYS.has(k) && v.length <= 500) params.append(k, v);
  }
  for (const [k, v] of Object.entries(result)) if (v !== undefined) params.set(k, v);
  const page = toStudents ? "students" : "enrollments";
  return `/admin/offerings/${slug}/${page}?${params.toString()}#${toStudents ? "result" : section}`;
}

export function adminBack(formData: FormData, slug: string, result: Record<string, string | undefined>, section: string): never {
  redirect(adminReturnUrl(formData, slug, result, section));
}
