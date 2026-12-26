import { SiteHeader } from "../../brand";
import { SignOut } from "../sign-out";
import "./account.css";

export function AccountHeader({ settings = false }: { settings?: boolean }) {
  return <SiteHeader>
    <div className="account-navigation">
      {settings ? <a href="/app">Repositories</a> : <a href="/app/account">Account settings</a>}
      <SignOut />
    </div>
  </SiteHeader>;
}
