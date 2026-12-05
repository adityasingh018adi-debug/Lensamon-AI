import { Suspense } from "react";
import { SetPasswordForm } from "@/components/SetPasswordForm";
export default function AcceptInvite() {
  return <Suspense><SetPasswordForm mode="invite" /></Suspense>;
}
