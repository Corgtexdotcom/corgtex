import { MemberDayPage, type DayProps } from "../today/MemberDayPage";

export const dynamic = "force-dynamic";

export default async function Page(props: DayProps) {
  return MemberDayPage(props, "today");
}
