import { FolderGit2, Settings } from "lucide-react";
import { SiteHeader } from "../../brand";
import { SignOut } from "../sign-out";
import "./account.css";

export function AccountHeader({ settings = false }: { settings?: boolean }) {
  return <SiteHeader>
    <div className="account-navigation">
      {settings
        ? <a href="/app">Repositories<FolderGit2 size={16} strokeWidth={1.5} aria-hidden /></a>
        : <a href="/app/account">Account settings<Settings size={16} strokeWidth={1.5} aria-hidden /></a>}
      <SignOut />
    </div>
  </SiteHeader>;
}
