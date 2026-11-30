// Pure (no fs): used by client components such as the course sidebar.
/** Consecutive lessons that share a `module:` heading (lessons without one get their own group). */
export function groupModules<M extends { group?: string }>(modules: readonly M[]): { group?: string; modules: M[] }[] {
  const out: { group?: string; modules: M[] }[] = [];
  for (const m of modules) {
    const last = out[out.length - 1];
    if (last && m.group && last.group === m.group) last.modules.push(m);
    else out.push({ ...(m.group ? { group: m.group } : {}), modules: [m] });
  }
  return out;
}
