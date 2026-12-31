/** One name for each kind of access, used wherever a person's role is shown. */
export type RoleInfo = { role: string; is_owner?: boolean; position?: string | null };
export function roleName(u: RoleInfo): string {
  if (u.role === "super_admin") return "Super Admin";
  if (u.is_owner) return "Owner";
  if (u.role === "client_admin") return "Client Admin";
  return u.position === "location_manager" ? "Location Manager" : u.position === "supervisor" ? "Supervisor" : "Viewer";
}
