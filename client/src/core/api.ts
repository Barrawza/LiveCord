import type { Attachment, Channel, Guild, GuildSummary, Message, Session, User } from "./types";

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

export function wsUrl(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/^http/i, "ws")}/ws?token=${encodeURIComponent(token)}`;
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
  sendMessage = (channelId: number, content: string, attachmentId?: number) =>
    this.req<Message>("POST", `/api/channels/${channelId}/messages`, {
      content,
      attachment_id: attachmentId ?? null,
    });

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
