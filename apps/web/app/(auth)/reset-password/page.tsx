import { Suspense } from "react";
import { SetPasswordForm } from "@/components/SetPasswordForm";
export default function ResetPassword() {
  return <Suspense><SetPasswordForm mode="reset" /></Suspense>;
}
