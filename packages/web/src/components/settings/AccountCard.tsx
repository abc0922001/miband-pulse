import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, User, UserCog } from 'lucide-react';
import { ApiAuthError, PulseApiClient } from '../../lib/api';
import { copy, type Lang } from '../../lib/i18n';
import type { AuthUser, FamilyMemberSummary } from '../../lib/types';

interface AccountCardProps {
  lang: Lang;
  api: PulseApiClient;
  activeUser: AuthUser;
  needsCurrentPassword: boolean;
  onAccountSaved: (
    user: AuthUser,
    opts: {
      passwordChanged: boolean;
      newToken?: string;
      updatedMembers?: FamilyMemberSummary[];
    },
  ) => void;
  onUnauthorized?: () => void;
}

export function AccountCard({
  lang,
  api,
  activeUser,
  needsCurrentPassword,
  onAccountSaved,
  onUnauthorized,
}: AccountCardProps) {
  const t = copy[lang];
  const [editingAccount, setEditingAccount] = useState(false);
  const [changePassword, setChangePassword] = useState(false);
  const [accDisplayName, setAccDisplayName] = useState(activeUser.displayName);
  const [accUsername, setAccUsername] = useState(activeUser.username);
  const [accCurrentPass, setAccCurrentPass] = useState('');
  const [accNewPass, setAccNewPass] = useState('');
  const [showAccCurrentPass, setShowAccCurrentPass] = useState(false);
  const [showAccNewPass, setShowAccNewPass] = useState(false);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [accountMessage, setAccountMessage] = useState<string | null>(null);
  const [accountBusy, setAccountBusy] = useState(false);
  const mountedRef = useRef(true);
  const prevUserIdRef = useRef(activeUser.id);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setAccDisplayName(activeUser.displayName);
    setAccUsername(activeUser.username);
    if (prevUserIdRef.current !== activeUser.id) {
      prevUserIdRef.current = activeUser.id;
      setAccountError(null);
      setAccountMessage(null);
      setEditingAccount(false);
      setChangePassword(false);
      setAccCurrentPass('');
      setAccNewPass('');
    }
  }, [activeUser.id, activeUser.displayName, activeUser.username]);

  async function handleSaveAccount(e: React.FormEvent) {
    e.preventDefault();
    setAccountError(null);
    setAccountMessage(null);
    setAccountBusy(true);
    const didChangePass = Boolean(changePassword && accNewPass);
    try {
      const res = await api.updateAccount({
        displayName: accDisplayName,
        username: accUsername,
        ...(didChangePass ? { currentPassword: accCurrentPass, newPassword: accNewPass } : {}),
      });
      if (!mountedRef.current) return;
      setAccCurrentPass('');
      setAccNewPass('');
      setChangePassword(false);
      setEditingAccount(false);
      setAccountMessage(t.saved);
      const activeApi = res.token ? new PulseApiClient(res.token) : api;
      let updatedMembers: FamilyMemberSummary[] | undefined;
      if (res.user.role === 'admin') {
        try {
          const usersRes = await activeApi.listUsers();
          if (mountedRef.current) {
            updatedMembers = usersRes.users;
          }
        } catch {
          // Never block persisting a newly rotated session token if refreshing the member list fails.
        }
      }
      onAccountSaved(res.user, {
        passwordChanged: didChangePass,
        newToken: res.token,
        updatedMembers,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiAuthError) {
        onUnauthorized?.();
      } else {
        setAccountError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) setAccountBusy(false);
    }
  }

  return (
    <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
          <User className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
          {t.accountSection}
        </h3>
        <span
          className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
            activeUser.role === 'admin'
              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
              : 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300'
          }`}
        >
          {activeUser.role === 'admin' ? t.roleAdmin : t.roleMember}
        </span>
      </div>

      <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-zinc-200/80 bg-zinc-50 px-3.5 py-2.5 dark:border-transparent dark:bg-zinc-950/80">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-sm font-bold text-emerald-700 dark:text-emerald-400">
            {activeUser.displayName.slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {activeUser.displayName}
            </div>
            <div className="truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
              @{activeUser.username}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setEditingAccount((v) => !v);
            setChangePassword(false);
            setAccCurrentPass('');
            setAccNewPass('');
            setAccountError(null);
            setAccountMessage(null);
          }}
          className="flex shrink-0 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <UserCog className="h-3.5 w-3.5" />
          {editingAccount ? t.cancel : t.editAccountBtn}
        </button>
      </div>

      {accountError && (
        <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
          {accountError}
        </div>
      )}
      {accountMessage && (
        <div className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
          {accountMessage}
        </div>
      )}

      {editingAccount && (
        <form
          onSubmit={handleSaveAccount}
          className="mt-3 space-y-2.5 border-t border-zinc-200/80 pt-3 dark:border-white/8"
        >
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block text-[11px] text-zinc-600 dark:text-zinc-400">
                {t.displayNameLabel}
              </label>
              <input
                type="text"
                value={accDisplayName}
                onChange={(e) => setAccDisplayName(e.target.value)}
                className="h-9 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-zinc-600 dark:text-zinc-400">
                {t.accountUsernameLabel}
              </label>
              <input
                type="text"
                value={accUsername}
                autoCapitalize="none"
                autoCorrect="off"
                onChange={(e) => setAccUsername(e.target.value)}
                className="h-9 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 font-mono text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
              />
            </div>
          </div>

          <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-xs text-zinc-600 dark:text-zinc-300">
            <input
              type="checkbox"
              checked={changePassword}
              onChange={(e) => {
                setChangePassword(e.target.checked);
                if (!e.target.checked) {
                  setAccCurrentPass('');
                  setAccNewPass('');
                }
              }}
              className="h-3.5 w-3.5 rounded border-zinc-300 accent-emerald-600 dark:border-white/20 dark:accent-emerald-400"
            />
            <span>{t.changePasswordToggle}</span>
          </label>

          {changePassword && (
            <div className="space-y-2.5">
              {needsCurrentPassword && (
                <div>
                  <label className="mb-1 block text-[11px] text-zinc-600 dark:text-zinc-400">
                    {t.currentPasswordLabel}
                  </label>
                  <div className="relative">
                    <input
                      type={showAccCurrentPass ? 'text' : 'password'}
                      required={Boolean(accNewPass)}
                      value={accCurrentPass}
                      onChange={(e) => setAccCurrentPass(e.target.value)}
                      className="h-9 w-full rounded-xl border border-zinc-200 bg-zinc-50 pl-3 pr-9 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
                    />
                    <button
                      type="button"
                      onClick={() => setShowAccCurrentPass((v) => !v)}
                      aria-label={showAccCurrentPass ? t.hideToken : t.showToken}
                      className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200"
                    >
                      {showAccCurrentPass ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              )}
              <div>
                <label className="mb-1 block text-[11px] text-zinc-600 dark:text-zinc-400">
                  {t.newPasswordLabel}
                </label>
                <div className="relative">
                  <input
                    type={showAccNewPass ? 'text' : 'password'}
                    minLength={accNewPass ? 4 : undefined}
                    value={accNewPass}
                    onChange={(e) => setAccNewPass(e.target.value)}
                    className="h-9 w-full rounded-xl border border-zinc-200 bg-zinc-50 pl-3 pr-9 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
                  />
                  <button
                    type="button"
                    onClick={() => setShowAccNewPass((v) => !v)}
                    aria-label={showAccNewPass ? t.hideToken : t.showToken}
                    className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200"
                  >
                    {showAccNewPass ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>
            </div>
          )}
          <button
            type="submit"
            disabled={accountBusy}
            className="w-full rounded-xl bg-zinc-900 py-2 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
          >
            {t.saveAccountBtn}
          </button>
        </form>
      )}
    </div>
  );
}
