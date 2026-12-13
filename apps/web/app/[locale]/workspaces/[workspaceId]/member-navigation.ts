import type { NavGroup, NavItem } from "@/lib/nav-config";

// These are views of the existing module. Keep its access check and every
// original destination. Mobile moves the less frequent destinations into More.
export function withMemberViews(groups: NavGroup[], practices: boolean): NavGroup[] {
  const actions = groups.flatMap(group => group.items).find(item => item.href === "/actions");
  if (!actions || !groups.length) return groups;
  const first: NavItem[] = [
    { moduleKey: actions.moduleKey, href: "/today", labelKey: "memberToday", icon: "meetings", mobilePrimaryOrder: 1 },
    { moduleKey: actions.moduleKey, href: "/team", labelKey: "memberTeam", icon: "members", mobilePrimaryOrder: 2 },
  ];
  if (practices) first.push({ moduleKey: actions.moduleKey, href: "/practices", labelKey: "memberPractices", icon: "agreements" });
  return groups.map((group, index) => ({
    ...group,
    items: [
      ...(index === 0 ? first : []),
      ...group.items.map(item => item.href === "/actions" ? { ...item, mobilePrimaryOrder: 3 }
        : item.href === "/notifications" ? { ...item, mobilePrimaryOrder: 4 } : item),
    ],
  }));
}
