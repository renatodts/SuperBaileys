// The page of v0.1.0 stays up beside this api while an update runs, and in tabs left open: what it
// reads and this version has no more (118-workspaces-only criterion 23).

/**
 * What v0.1.0 needs in `/me` besides what is there now. One organization holds everything the person
 * has, so its picker stays away, and nobody runs it: what a master did there is refused by this api.
 */
export function oldMe(companies: readonly { id: string; name: string }[]) {
  const [first] = companies;
  return {
    agencies: first ? [{ id: first.id, name: first.name, isMaster: false }] : [],
    activeAgencyId: first?.id ?? null,
    isMaster: false,
  };
}
