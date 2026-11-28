import type { Attachment, Channel, Friends, Friendship, Guild, GuildSummary, Message, Profile, ProfileConnection, Session, User } from "./types";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** "192.168.1.5:8080" -> "http://192.168.1.5:8080"; strips trailing slashes. */
export function normalizeServerUrl(input: string): string {
  let s = input.trim();
  if (!s) throw new ApiError(0, "Enter a server address");
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  s = s.replace(/\/+$/, "");
  try {
    new URL(s);
  } catch {
    throw new ApiError(0, "That server address is not valid");
  }
  return s;
}

export function wsUrl(baseUrl: string, token: string, client: "desktop" | "mobile" = "desktop"): string {
  return `${baseUrl.replace(/^http/i, "ws")}/ws?token=${encodeURIComponent(token)}&client=${client}`;
}

async function parse<T>(resp: Response): Promise<T> {
  if (resp.ok) return (await resp.json()) as T;
  let message = `Request failed (${resp.status})`;
  try {
    const body = (await resp.json()) as { error?: string };
    if (body.error) message = body.error;
  } catch {
    /* non-JSON error body */
  }
  throw new ApiError(resp.status, message);
}

async function send(input: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch {
    throw new ApiError(0, "Cannot reach the server. Check the address and your connection.");
  }
}

export async function authenticate(
  baseUrl: string,
  mode: "login" | "register",
  username: string,
  password: string,
): Promise<Session> {
  const resp = await send(`${baseUrl}/api/${mode}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const data = await parse<{ token: string; user: User }>(resp);
  return { baseUrl, token: data.token, user: data.user };
}

export interface ServerConfig {
  giphy_key: string | null;
  server_version: string;
}

export class Api {
  constructor(
    public readonly baseUrl: string,
    public readonly token: string,
  ) {}

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const resp = await send(`${this.baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return parse<T>(resp);
  }

  me = () => this.req<User>("GET", "/api/me");
  logout = () => this.req<{ ok: boolean }>("POST", "/api/logout");
  config = () => this.req<ServerConfig>("GET", "/api/config");
  deleteAvatar = () => this.req<User>("DELETE", "/api/me/avatar");
  async setAvatar(photo: Blob): Promise<User> {
    const form = new FormData();
    form.append("file", photo, "avatar");
    const resp = await send(`${this.baseUrl}/api/me/avatar`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}` },
      body: form,
    });
    return parse<User>(resp);
  }
  /** <img>-friendly URL of a user's photo; `version` busts the cache when the photo changes. */
  avatarUrl(userId: number, version: number): string {
    return `${this.baseUrl}/api/users/${userId}/avatar?v=${version}&token=${encodeURIComponent(this.token)}`;
  }
  profile = (userId: number) => this.req<Profile>("GET", `/api/users/${userId}/profile`);
  saveProfile = (p: { nickname: string; bio: string; connections: ProfileConnection[] }) =>
    this.req<User>("PUT", "/api/me/profile", p);
  changePassword = (current_password: string, new_password: string) =>
    this.req<{ ok: boolean }>("POST", "/api/me/password", { current_password, new_password });

  friends = () => this.req<Friends>("GET", "/api/friends");
  requestFriend = (userId: number) => this.req<{ friendship: Friendship }>("POST", "/api/friends", { user_id: userId });
  acceptFriend = (userId: number) => this.req<{ friendship: Friendship }>("POST", `/api/friends/${userId}/accept`);
  removeFriend = (userId: number) => this.req<{ friendship: Friendship }>("DELETE", `/api/friends/${userId}`);
  blocks = () => this.req<number[]>("GET", "/api/blocks");
  block = (userId: number) => this.req<unknown>("PUT", `/api/blocks/${userId}`, {});
  unblock = (userId: number) => this.req<unknown>("DELETE", `/api/blocks/${userId}`);
  report = (userId: number, reason: string, messageId?: number) =>
    this.req<{ ok: boolean }>("POST", "/api/reports", { user_id: userId, reason, message_id: messageId ?? null });
  searchMessages = (channelId: number, q: string) =>
    this.req<Message[]>("GET", `/api/channels/${channelId}/search?q=${encodeURIComponent(q)}`);

  searchUsers = (q: string) => this.req<User[]>("GET", `/api/users/search?q=${encodeURIComponent(q)}`);

  guilds = () => this.req<GuildSummary[]>("GET", "/api/guilds");
  guild = (id: number) => this.req<Guild>("GET", `/api/guilds/${id}`);
  createGuild = (name: string) => this.req<Guild>("POST", "/api/guilds", { name });
  joinGuild = (code: string) => this.req<Guild>("POST", "/api/guilds/join", { code });
  createInvite = (guildId: number) => this.req<{ code: string }>("POST", `/api/guilds/${guildId}/invite`);
  createChannel = (guildId: number, name: string, kind: "text" | "voice") =>
    this.req<Channel>("POST", `/api/guilds/${guildId}/channels`, { name, kind });

  dms = () => this.req<Channel[]>("GET", "/api/dms");
  createDm = (userIds: number[], name?: string) => this.req<Channel>("POST", "/api/dms", { user_ids: userIds, name });

  messages = (channelId: number, before?: number, limit = 50) =>
    this.req<Message[]>(
      "GET",
      `/api/channels/${channelId}/messages?limit=${limit}${before ? `&before=${before}` : ""}`,
    );
  sendMessage = (channelId: number, content: string, attachmentIds: number[] = [], replyTo?: number) =>
    this.req<Message>("POST", `/api/channels/${channelId}/messages`, {
      content,
      attachment_ids: attachmentIds,
      ...(replyTo ? { reply_to: replyTo } : {}),
    });

  pins = (channelId: number) => this.req<Message[]>("GET", `/api/channels/${channelId}/pins`);
  pin = (channelId: number, messageId: number) =>
    this.req<Message>("PUT", `/api/channels/${channelId}/pins/${messageId}`, {});
  unpin = (channelId: number, messageId: number) =>
    this.req<Message>("DELETE", `/api/channels/${channelId}/pins/${messageId}`);
  addGroupMembers = (channelId: number, userIds: number[]) =>
    this.req<Channel>("POST", `/api/channels/${channelId}/members`, { user_ids: userIds });
  removeGroupMember = (channelId: number, userId: number) =>
    this.req<Channel>("DELETE", `/api/channels/${channelId}/members/${userId}`);

  async upload(file: File): Promise<Attachment> {
    const form = new FormData();
    form.append("file", file, file.name);
    const resp = await send(`${this.baseUrl}/api/upload`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}` },
      body: form,
    });
    return parse<Attachment>(resp);
  }

  /** Upload with progress (XMLHttpRequest reports it; fetch cannot). Falls back to fetch when XHR is unavailable. */
  uploadWithProgress(file: File, onProgress: (fraction: number) => void): Promise<Attachment> {
    if (typeof XMLHttpRequest === "undefined") return this.upload(file);
    return new Promise<Attachment>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `${this.baseUrl}/api/upload`);
      xhr.setRequestHeader("authorization", `Bearer ${this.token}`);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
      };
      xhr.onerror = () => reject(new ApiError(0, "Cannot reach the server. Check the address and your connection."));
      xhr.onload = () => {
        let body: unknown = null;
        try {
          body = JSON.parse(xhr.responseText);
        } catch {
          /* not JSON */
        }
        if (xhr.status >= 200 && xhr.status < 300 && body) {
          onProgress(1);
          resolve(body as Attachment);
        } else {
          const msg = (body as { error?: string } | null)?.error;
          reject(new ApiError(xhr.status, msg ?? (xhr.status === 413 ? "That file is too large." : `Upload failed (${xhr.status})`)));
        }
      };
      const form = new FormData();
      form.append("file", file, file.name);
      xhr.send(form);
    });
  }

  /** URL usable in <img src>; carries the token in the query because <img> cannot set headers. */
  fileUrl(attachmentId: number): string {
    return `${this.baseUrl}/api/files/${attachmentId}?token=${encodeURIComponent(this.token)}`;
  }

  async fileBlob(attachmentId: number): Promise<Blob> {
    const resp = await send(`${this.baseUrl}/api/files/${attachmentId}`, {
      headers: { authorization: `Bearer ${this.token}` },
    });
    if (!resp.ok) throw new ApiError(resp.status, `Download failed (${resp.status})`);
    return resp.blob();
  }
}
