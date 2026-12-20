import type { NavGroup, NavItem } from "@/lib/nav-config";

// These are views of the existing module. Keep its access check and every
// original destination. Mobile moves the less frequent destinations into More.
export function withMemberViews(
  groups: NavGroup[], practices: boolean, { home = true, world = false }: { home?: boolean; world?: boolean } = {},
): NavGroup[] {
  const actions = groups.flatMap(group => group.items).find(item => item.href === "/actions");
  if (!actions || (!home && !world)) return groups;
  const { moduleKey } = actions;
  const first: NavItem[] = [];
  if (home) first.push({ moduleKey, href: "/today", labelKey: "memberToday", icon: "meetings", mobilePrimaryOrder: 1 });
  if (world) first.push({ moduleKey, href: "/world", labelKey: "memberWorld", icon: "world", mobilePrimaryOrder: 2 });
  if (home) {
    first.push({ moduleKey, href: "/team", labelKey: "memberTeam", icon: "members", mobilePrimaryOrder: world ? 5 : 2 });
    if (practices) first.push({ moduleKey, href: "/practices", labelKey: "memberPractices", icon: "agreements" });
  }
  return groups.map((group, index) => ({
    ...group,
    items: [
      ...(index === 0 ? first : []),
      ...group.items.map(item => {
        if (!home) return item;
        if (item.href === "/actions") return { ...item, mobilePrimaryOrder: 3 };
        if (item.href === "/notifications") return { ...item, mobilePrimaryOrder: 4 };
        return item;
      }),
    ],
  }));
}
