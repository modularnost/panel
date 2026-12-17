import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";
import { api, call, retryableQueryError } from "../api/client";
import type { Token, User, UserCreate } from "../api/generated";
import { Button } from "../components/Button";
import { Dialog } from "../components/Dialog";
import { useDialogs } from "../components/Dialogs";
import { Icon } from "../components/Icon";
import { ListTools } from "../components/ListTools";
import { RefreshWarning } from "../components/RefreshWarning";
import { Select } from "../components/Select";
import { Table } from "../components/Table";
import { TextField } from "../components/TextField";
import "./Users.css";

type Role = UserCreate["role"];
const roles: Role[] = ["viewer", "operator", "admin"];
const roleLabels = { viewer: "Viewer", operator: "Operator", admin: "Admin" };

function effectiveTokenRole(token: Token, ownerRole?: string) {
  const owner = roles.findIndex(role => role === ownerRole);
  if (owner < 0) return "Unavailable";
  if (!token.role) return `${roleLabels[roles[owner]]} (inherited)`;
  const limit = roles.findIndex(role => role === token.role);
  return limit < 0 ? "Unavailable" : roleLabels[roles[Math.min(owner, limit)]];
}

function rows<T>(query: UseQueryResult<T[]>) {
  return query.isError && !retryableQueryError(query.error) ? undefined : query.data;
}

function Inventory<T>({ query, label, searchBy, empty, children }: {
  query: UseQueryResult<T[]>;
  label: string;
  searchBy: (item: T) => string;
  empty: ReactNode;
  children: (items: T[]) => ReactNode;
}) {
  const items = rows(query);
  if (!items) {
    return query.isError ? (
      <div role="alert">
        <p className="error">{query.error.message}</p>
        <Button variant="text" disabled={query.isFetching} onClick={() => query.refetch()}>Retry</Button>
      </div>
    ) : <p role="status">Loading {label}…</p>;
  }
  return <>
    <RefreshWarning error={query.error} />
    {!items.length ? empty : items.length <= 10 ? children(items) : (
      <SearchList items={items} label={label} searchBy={searchBy}>{children}</SearchList>
    )}
  </>;
}

function SearchList<T>({ items, label, searchBy, children }: {
  items: T[];
  label: string;
  searchBy: (item: T) => string;
  children: (items: T[]) => ReactNode;
}) {
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  const matches = items.filter(item => searchBy(item).toLowerCase().includes(term));
  return <>
    <ListTools label={`Search ${label}`} value={search} onChange={setSearch}>
      {search && <Button variant="text" onClick={() => setSearch("")}>Clear filters</Button>}
    </ListTools>
    {matches.length ? children(matches) : <p role="status">No matching {label}.</p>}
  </>;
}

type Editor = { kind: "user" | "token" } | { kind: "role"; user: User };

function restoreAction(button: HTMLButtonElement, heading: HTMLElement | null) {
  requestAnimationFrame(() => {
    if (document.activeElement !== document.body) return;
    if (button.isConnected && !button.disabled) button.focus();
    else heading?.querySelector("button")?.focus();
  });
}

export function Users() {
  const client = useQueryClient();
  const reload = (key: string) => client.invalidateQueries({ queryKey: [key] });
  const users = useQuery({ queryKey: ["users"], queryFn: () => call(api.listUsers()) });
  const tokens = useQuery({ queryKey: ["tokens"], queryFn: () => call(api.listTokens()) });
  const userList = rows(users);
  const ownerRoles = new Map(userList?.map(user => [user.id, user.role]));
  const [editor, setEditor] = useState<Editor | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const usersHeading = useRef<HTMLElement>(null);
  const tokensHeading = useRef<HTMLElement>(null);
  const { confirm, prompt } = useDialogs();

  function open(button: HTMLButtonElement, next: Editor) {
    trigger.current = button;
    setEditor(next);
  }
  function close() {
    setEditor(null);
    requestAnimationFrame(() => trigger.current?.focus());
  }

  const password = useMutation({
    mutationFn: (v: { id: number; password: string }) => call(api.updateUser(v.id, { password: v.password })),
  });
  const remove = useMutation({
    mutationFn: (id: number) => call(api.deleteUser(id)),
    onSuccess: () => Promise.all([reload("users"), reload("tokens")]),
  });
  const revoke = useMutation({
    mutationFn: (id: number) => call(api.deleteToken(id)),
    onSuccess: () => reload("tokens"),
  });

  async function changePassword(user: User, button: HTMLButtonElement) {
    const value = await prompt({
      title: `New password for ${user.username}`, message: "Their sessions end.",
      label: "Password", type: "password", minLength: 8, action: "Change",
    });
    const restore = () => restoreAction(button, usersHeading.current);
    if (value) password.mutate({ id: user.id, password: value }, { onSettled: restore });
    else restore();
  }

  async function deleteUser(user: User, button: HTMLButtonElement) {
    const restore = () => restoreAction(button, usersHeading.current);
    if (await confirm({
      title: `Delete ${user.username}?`, message: "Their sessions and tokens go with them.",
      action: "Delete", danger: true,
    })) remove.mutate(user.id, { onSettled: restore });
    else restore();
  }

  async function revokeToken(token: Token, button: HTMLButtonElement) {
    const restore = () => restoreAction(button, tokensHeading.current);
    if (await confirm({
      title: `Revoke ${token.name} for ${token.username}?`,
      message: `Anything using token #${token.id} will lose access.`,
      action: "Revoke", danger: true,
    })) revoke.mutate(token.id, { onSettled: restore });
    else restore();
  }

  return (
    <div className="users-page">
      <header ref={usersHeading} className="toolbar network-heading">
        <h1>Users</h1>
        <Button onClick={e => open(e.currentTarget, { kind: "user" })}>
          <Icon name="add" size={18} />Create user
        </Button>
      </header>
      <Inventory query={users} label="users" searchBy={u => u.username} empty={<p>No users.</p>}>
        {items => (
          <Table className="access-list" aria-label="Users">
            <thead><tr><th scope="col">User</th><th scope="col">Role</th><th scope="col">Actions</th></tr></thead>
            <tbody>
              {items.map(user => (
                <tr key={user.id}>
                  <th scope="row">{user.username}</th>
                  <td><span className="access-label">Role </span>{roleLabels[user.role as Role] ?? user.role}</td>
                  <td>
                    <Button variant="text" aria-label={`Change role for ${user.username}`}
                      onClick={e => open(e.currentTarget, { kind: "role", user })}>Change role</Button>
                    <Button variant="text" disabled={password.isPending} aria-label={`Change password for ${user.username}`}
                      onClick={e => changePassword(user, e.currentTarget)}>Change password</Button>
                    <Button variant="text" disabled={remove.isPending} aria-label={`Delete ${user.username}`}
                      onClick={e => deleteUser(user, e.currentTarget)}>Delete</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Inventory>
      {password.isError && <p className="error" role="alert">{password.error.message}</p>}
      {password.isSuccess && <p role="status">Password changed.</p>}
      {remove.isError && <p className="error" role="alert">{remove.error.message}</p>}

      <header ref={tokensHeading} className="toolbar network-heading">
        <h2>API tokens</h2>
        <Button disabled={!userList?.length || !rows(tokens)} onClick={e => open(e.currentTarget, { kind: "token" })}>
          <Icon name="add" size={18} />Create token
        </Button>
      </header>
      <Inventory query={tokens} label="tokens" searchBy={t => `${t.name} ${t.username}`} empty={
        <section className="access-empty">
          <Icon name="lock" size={32} />
          <h3>No API tokens yet</h3>
          <p>Create a token to let a script call the API on behalf of a user.</p>
        </section>
      }>
        {items => (
          <Table className="access-list" aria-label="API tokens">
            <thead><tr>{["Name", "User", "Role", "Expires", "Actions"].map(title =>
              <th key={title} scope="col">{title}</th>)}</tr></thead>
            <tbody>
              {items.map(token => (
                <tr key={token.id}>
                  <th scope="row">{token.name}</th>
                  <td><span className="access-label">User </span>{token.username}</td>
                  <td><span className="access-label">Role </span>{effectiveTokenRole(token, ownerRoles.get(token.user_id))}</td>
                  <td><span className="access-label">Expires </span>
                    {token.expires_at ? new Date(token.expires_at).toLocaleDateString() : "never"}
                  </td>
                  <td>
                    <Button variant="text" disabled={revoke.isPending} aria-label={`Revoke ${token.name} for ${token.username}`}
                      onClick={e => revokeToken(token, e.currentTarget)}>Revoke</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Inventory>
      {revoke.isError && <p className="error" role="alert">{revoke.error.message}</p>}
      {editor?.kind === "token" && <TokenDialog users={userList ?? []} close={close} />}
      {editor && editor.kind !== "token" && <UserDialog user={editor.kind === "role" ? editor.user : undefined} close={close} />}
    </div>
  );
}

function UserDialog({ user, close }: { user?: User; close: () => void }) {
  const client = useQueryClient();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Role>((user?.role as Role) ?? "viewer");
  const save = useMutation({
    mutationFn: async () => {
      if (user) await call(api.updateUser(user.id, { role }));
      else await call(api.createUser({ username: username.trim(), password, role }));
    },
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ["users"] });
      close();
    },
  });
  const ready = user ? role !== user.role : username.trim() && password.length >= 8;
  return (
    <Dialog headline={user ? `Change role for ${user.username}` : "Create user"}
      onDismiss={close} dismissible={!save.isPending} actions={<>
        <Button variant="text" disabled={save.isPending} onClick={close}>Cancel</Button>
        <Button form="user-editor" disabled={save.isPending || !ready}>
          {save.isPending ? "Saving…" : user ? "Save" : "Create user"}
        </Button>
      </>}>
      <form className="access-fields" id="user-editor" onSubmit={e => {
        e.preventDefault();
        if (ready && !save.isPending) save.mutate();
      }}>
        {!user && <>
          <TextField label="Username" autoComplete="off" autoFocus required value={username}
            disabled={save.isPending} onChange={setUsername} />
          <TextField label="Password" type="password" autoComplete="new-password" required minLength={8}
            supportingText="At least 8 characters" value={password} disabled={save.isPending} onChange={setPassword} />
        </>}
        <Select label="Role" value={role} disabled={save.isPending} onChange={v => setRole(v as Role)}>
          {roles.map(r => <option key={r} value={r}>{roleLabels[r]}</option>)}
        </Select>
        {save.isError && <p className="error" role="alert">{save.error.message}</p>}
      </form>
    </Dialog>
  );
}

function TokenDialog({ users, close }: { users: User[]; close: () => void }) {
  const client = useQueryClient();
  const [owner, setOwner] = useState(0);
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role | "">("");
  const [days, setDays] = useState("");
  const [notice, setNotice] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const create = useMutation({
    gcTime: 0,
    mutationFn: () => call(api.createToken({
      user_id: owner, name: name.trim(), role: role || undefined, days: days ? Number(days) : undefined,
    })),
    onSuccess: () => { client.invalidateQueries({ queryKey: ["tokens"] }); },
  });
  async function copy() {
    if (!create.data) return;
    try {
      await navigator.clipboard.writeText(create.data.token);
      setNotice("Token copied.");
    } catch {
      input.current?.focus();
      input.current?.select();
      setNotice("Clipboard unavailable. Copy the selected token manually.");
    }
  }
  if (create.data) return (
    <Dialog key="created" headline="Token created" dismissible={false} onDismiss={close} actions={<>
      <Button variant="text" onClick={copy}>Copy token</Button>
      <Button onClick={close}>Done</Button>
    </>}>
      <p>You’ll only see this token once.</p>
      <textarea ref={input} className="output token-value" rows={3} aria-label="API token" autoComplete="off"
        value={create.data.token} readOnly onFocus={e => e.currentTarget.select()} />
      <div role="status">{notice}</div>
    </Dialog>
  );

  const validDays = /^\d*$/.test(days) && Number(days) <= 3650;
  const ownerRole = users.find(u => u.id === owner)?.role;
  const availableRoles = roles.slice(0, roles.findIndex(r => r === ownerRole) + 1);
  const ready = ownerRole && (!role || availableRoles.includes(role)) && name.trim() && validDays;
  return (
    <Dialog headline="Create token" onDismiss={close} dismissible={!create.isPending} actions={<>
      <Button variant="text" disabled={create.isPending} onClick={close}>Cancel</Button>
      <Button form="token-editor" disabled={create.isPending || !ready}>
        {create.isPending ? "Creating…" : "Create token"}
      </Button>
    </>}>
      <form className="access-fields" id="token-editor" onSubmit={e => {
        e.preventDefault();
        if (ready && !create.isPending) create.mutate();
      }}>
        <Select label="User" required value={owner} disabled={create.isPending} onChange={v => {
          setOwner(Number(v));
          setRole("");
        }}>
          <option value={0}>Choose…</option>
          {users.map(u => <option key={u.id} value={u.id}>{u.username}</option>)}
        </Select>
        <TextField label="Name" required value={name} disabled={create.isPending} onChange={setName} />
        <Select label="Role" value={role} disabled={!ownerRole || create.isPending} onChange={v => setRole(v as Role | "")}>
          <option value="">Current role</option>
          {availableRoles.map(r => <option key={r} value={r}>{roleLabels[r]}</option>)}
        </Select>
        <TextField label="Days" inputMode="numeric" placeholder="never expires" value={days}
          disabled={create.isPending} onChange={setDays} error={validDays ? undefined : "Enter a whole number from 0 to 3650."} />
        {create.isError && <p className="error" role="alert">{create.error.message}</p>}
      </form>
    </Dialog>
  );
}
