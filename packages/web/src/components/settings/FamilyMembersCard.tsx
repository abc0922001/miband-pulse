import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Plus, Trash2, Users } from 'lucide-react';
import { ApiAuthError, PulseApiClient } from '../../lib/api';
import { copy, type Lang } from '../../lib/i18n';
import type { AuthUser, FamilyMemberSummary, UserRole } from '../../lib/types';

interface FamilyMembersCardProps {
  lang: Lang;
  api: PulseApiClient;
  authRequired: boolean;
  activeUser: AuthUser;
  members: FamilyMemberSummary[];
  onMembersUpdated: (members: FamilyMemberSummary[]) => void;
  onSelfUpdated: (user: AuthUser, newToken?: string) => void;
  onUsersChanged: () => void;
  onUnauthorized?: () => void;
}

export function FamilyMembersCard({
  lang,
  api,
  authRequired,
  activeUser,
  members,
  onMembersUpdated,
  onSelfUpdated,
  onUsersChanged,
  onUnauthorized,
}: FamilyMembersCardProps) {
  const t = copy[lang];
  const [familyError, setFamilyError] = useState<string | null>(null);
  const [familyMessage, setFamilyMessage] = useState<string | null>(null);
  const [familyBusy, setFamilyBusy] = useState(false);
  const [addingMember, setAddingMember] = useState(false);
  const [newName, setNewName] = useState('');
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('member');
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editUsername, setEditUsername] = useState('');
  const [editPassword, setEditPassword] = useState('');
  const [editRole, setEditRole] = useState<UserRole>('member');
  const [confirmDeleteMemberId, setConfirmDeleteMemberId] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const prevUserIdRef = useRef(activeUser.id);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (prevUserIdRef.current !== activeUser.id) {
      prevUserIdRef.current = activeUser.id;
      setFamilyError(null);
      setFamilyMessage(null);
      setAddingMember(false);
      setEditingMemberId(null);
      setConfirmDeleteMemberId(null);
    }
  }, [activeUser.id]);

  function handleApiError(err: unknown) {
    if (err instanceof ApiAuthError) {
      onUnauthorized?.();
      return;
    }
    setFamilyError(err instanceof Error ? err.message : String(err));
  }

  async function handleCreateMember(e: React.FormEvent) {
    e.preventDefault();
    setFamilyError(null);
    setFamilyMessage(null);
    setFamilyBusy(true);
    try {
      await api.createUser({
        displayName: newName,
        username: newUsername,
        password: newPassword || undefined,
        role: newRole,
      });
      setNewName('');
      setNewUsername('');
      setNewPassword('');
      setNewRole('member');
      setAddingMember(false);
      setFamilyMessage(t.memberAddedMsg);
      const usersRes = await api.listUsers();
      onMembersUpdated(usersRes.users);
      onUsersChanged();
    } catch (err) {
      handleApiError(err);
    } finally {
      setFamilyBusy(false);
    }
  }

  async function handleSaveMemberEdit(e: React.FormEvent, memberId: string) {
    e.preventDefault();
    setFamilyError(null);
    setFamilyMessage(null);
    setFamilyBusy(true);
    try {
      const isSelfEdit = memberId === activeUser.id;
      const res = await api.updateUser(memberId, {
        displayName: editName,
        username: editUsername,
        role: editRole,
        ...(!isSelfEdit && editPassword ? { password: editPassword } : {}),
      });
      if (!mountedRef.current) return;
      setEditingMemberId(null);
      setEditPassword('');
      setFamilyMessage(t.memberUpdatedMsg);
      if (isSelfEdit) {
        onSelfUpdated(res.user, res.token);
      }
      const activeApi = res.token ? new PulseApiClient(res.token) : api;
      const stillAdmin = isSelfEdit ? res.user.role === 'admin' : activeUser.role === 'admin';
      if (stillAdmin) {
        const usersRes = await activeApi.listUsers();
        if (!mountedRef.current) return;
        onMembersUpdated(usersRes.users);
      } else {
        onMembersUpdated([]);
      }
      if (!res.token) {
        onUsersChanged();
      }
    } catch (err) {
      handleApiError(err);
    } finally {
      setFamilyBusy(false);
    }
  }

  async function handleDeleteMember(member: FamilyMemberSummary) {
    setConfirmDeleteMemberId(null);
    setFamilyError(null);
    setFamilyMessage(null);
    setFamilyBusy(true);
    try {
      await api.deleteUser(member.id);
      const usersRes = await api.listUsers();
      onMembersUpdated(usersRes.users);
      onUsersChanged();
    } catch (err) {
      handleApiError(err);
    } finally {
      setFamilyBusy(false);
    }
  }

  return (
    <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
          <Users className="h-3.5 w-3.5 text-cyan-600 dark:text-cyan-400" />
          {t.familySection}
        </h3>
        <button
          type="button"
          onClick={() => {
            setAddingMember((v) => !v);
            setFamilyError(null);
            setFamilyMessage(null);
          }}
          className="flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
        >
          <Plus className="h-3.5 w-3.5" />
          {addingMember ? t.cancel : t.addMemberBtn}
        </button>
      </div>

      <p className="mt-1.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
        {t.familyHint}
      </p>

      {familyError && (
        <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
          {familyError}
        </div>
      )}
      {familyMessage && (
        <div className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
          {familyMessage}
        </div>
      )}

      {addingMember && (
        <form
          onSubmit={handleCreateMember}
          className="mt-3 space-y-2.5 rounded-xl border border-zinc-200/80 bg-zinc-50 p-3 dark:border-white/10 dark:bg-zinc-950/75"
        >
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={t.newMemberNamePlaceholder}
              className="h-9 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-900 focus:border-emerald-500 focus:outline-none dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
            />
            <input
              type="text"
              required
              autoCapitalize="none"
              autoCorrect="off"
              value={newUsername}
              onChange={(e) => setNewUsername(e.target.value)}
              placeholder={t.newMemberUserPlaceholder}
              className="h-9 rounded-lg border border-zinc-200 bg-white px-2.5 font-mono text-xs text-zinc-900 focus:border-emerald-500 focus:outline-none dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
            />
          </div>
          <div className="grid grid-cols-3 gap-2">
            <input
              type="password"
              required={authRequired}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={authRequired ? t.newMemberPassPlaceholder : t.newMemberPassOptional}
              className="col-span-2 h-9 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-900 focus:border-emerald-500 focus:outline-none dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
            />
            <div className="relative">
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as UserRole)}
                className="h-9 w-full appearance-none rounded-lg border border-zinc-200 bg-white pl-2.5 pr-7 text-xs text-zinc-900 focus:border-emerald-500 focus:outline-none dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
              >
                <option value="member">{t.roleMember}</option>
                <option value="admin">{t.roleAdmin}</option>
              </select>
              <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
            </div>
          </div>
          <button
            type="submit"
            disabled={familyBusy}
            className="w-full rounded-lg bg-emerald-600 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950"
          >
            {t.createMemberBtn}
          </button>
        </form>
      )}

      <div className="mt-3 space-y-2">
        {members.map((member) => {
          const isSelf = activeUser.id === member.id;
          const isEditingThis = editingMemberId === member.id;
          return (
            <div
              key={member.id}
              className="rounded-xl border border-zinc-200/80 bg-zinc-50 p-3 dark:border-white/6 dark:bg-zinc-950/70"
            >
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-zinc-200 text-xs font-bold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
                    {member.displayName.slice(0, 1).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        {member.displayName}
                      </span>
                      <span className="shrink-0 rounded-full bg-zinc-200/80 px-1.5 py-0.5 text-[10px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                        {member.role === 'admin' ? t.roleAdmin : t.roleMember}
                      </span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                      <span className="font-mono">@{member.username}</span>
                      <span>·</span>
                      <span
                        className={`whitespace-nowrap ${
                          member.miConnected
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-zinc-500 dark:text-zinc-400'
                        }`}
                      >
                        {member.miConnected ? t.miConnected : t.miDisconnected}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5 pl-[42px] sm:pl-0">
                  <button
                    type="button"
                    onClick={() => {
                      if (isEditingThis) {
                        setEditingMemberId(null);
                      } else {
                        setEditingMemberId(member.id);
                        setEditName(member.displayName);
                        setEditUsername(member.username);
                        setEditRole(member.role);
                        setEditPassword('');
                      }
                    }}
                    className="h-8 whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    {isEditingThis ? t.cancel : t.resetPasswordBtn}
                  </button>
                  {!isSelf && (
                    <button
                      type="button"
                      disabled={familyBusy}
                      onClick={() =>
                        setConfirmDeleteMemberId((cur) => (cur === member.id ? null : member.id))
                      }
                      aria-label={t.deleteMemberBtn}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-rose-500/30 bg-rose-500/10 text-rose-600 hover:bg-rose-500/20 disabled:opacity-50 dark:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {confirmDeleteMemberId === member.id && (
                <div className="mt-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3">
                  <p className="text-xs leading-relaxed text-rose-800 dark:text-rose-200">
                    {t.deleteMemberConfirm}
                  </p>
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={familyBusy}
                      onClick={() => void handleDeleteMember(member)}
                      className="flex-1 rounded-lg bg-rose-600 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                    >
                      {t.deleteMemberBtn}
                    </button>
                    <button
                      type="button"
                      disabled={familyBusy}
                      onClick={() => setConfirmDeleteMemberId(null)}
                      className="flex-1 rounded-lg border border-zinc-200 bg-white py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300"
                    >
                      {t.cancel}
                    </button>
                  </div>
                </div>
              )}

              {isEditingThis && (
                <form
                  onSubmit={(e) => void handleSaveMemberEdit(e, member.id)}
                  className="mt-2.5 space-y-2 border-t border-zinc-200/70 pt-2.5 dark:border-white/8"
                >
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      required
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      placeholder={t.displayNameLabel}
                      className="h-8 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-900 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
                    />
                    <input
                      type="text"
                      required
                      autoCapitalize="none"
                      value={editUsername}
                      onChange={(e) => setEditUsername(e.target.value)}
                      placeholder={t.accountUsernameLabel}
                      className="h-8 rounded-lg border border-zinc-200 bg-white px-2.5 font-mono text-xs text-zinc-900 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {isSelf ? (
                      <div className="col-span-2 flex items-center text-[11px] text-zinc-500 dark:text-zinc-400">
                        {t.selfPasswordHint}
                      </div>
                    ) : (
                      <input
                        type="password"
                        value={editPassword}
                        onChange={(e) => setEditPassword(e.target.value)}
                        placeholder={t.newPasswordLabel}
                        className="col-span-2 h-8 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-900 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
                      />
                    )}
                    <div className="relative">
                      <select
                        value={editRole}
                        onChange={(e) => setEditRole(e.target.value as UserRole)}
                        className="h-8 w-full appearance-none rounded-lg border border-zinc-200 bg-white pl-2 pr-6 text-xs text-zinc-900 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
                      >
                        <option value="member">{t.roleMember}</option>
                        <option value="admin">{t.roleAdmin}</option>
                      </select>
                      <ChevronDown className="pointer-events-none absolute right-1.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={familyBusy}
                    className="w-full rounded-lg bg-zinc-900 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950"
                  >
                    {t.saveAccountBtn}
                  </button>
                </form>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
