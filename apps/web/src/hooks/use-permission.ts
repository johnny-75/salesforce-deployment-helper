import { useQuery } from "@tanstack/react-query";
import { meQuery } from "@/lib/password-reset-api";

/**
 * Whether the signed-in user may do something, from the permissions the API sent with `/me`.
 * Only for showing or hiding controls: the API decides what is allowed.
 *
 * `const manage = usePermission(canManageProjects);`
 */
export function usePermission(check: (permissions: readonly string[]) => boolean): boolean {
  const permissions = useQuery({ ...meQuery, select: (me) => me.permissions }).data;
  return check(permissions ?? []);
}
