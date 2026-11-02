import type { Config } from "../../config/load.js";
import type { PrRef } from "@hou-ge/contracts";
export type Pull = { state: string; merged: boolean; draft: boolean;
  user: { login: string; id?: number; avatar_url?: string }; head: { sha: string }; title: string };
export function pullAuthor(pull: Pull) {
  const user=pull.user;
  if (!user || typeof user.login!=="string" || !Number.isSafeInteger(user.id) || !user.id || user.id<0) return null;
  let avatar:string|null=null;
  try {
    const url=new URL(user.avatar_url ?? "");
    if(url.protocol==="https:" && url.hostname==="avatars.githubusercontent.com" && !url.username && !url.password && !url.port) avatar=url.href;
  } catch {}
  return {id:String(user.id),login:user.login,avatar};
}
export type Review = { id: number; state: string; commit_id: string;
  user: { login: string } };
export interface GitHubPort {
  login: string;
  pull(ref: PrRef): Promise<Pull>;
  reviews(ref: PrRef): Promise<Review[]>;
  approve(ref: PrRef, sha: string): Promise<Review>;
}
export class GitHub implements GitHubPort {
  login = "";
  constructor(private config: Config) {}
  private path(ref: PrRef) {
    if (![ref.owner,ref.repo].every(value => /^[A-Za-z0-9_.-]+$/.test(value) && ![".",".."].includes(value)) ||
        !Number.isSafeInteger(ref.number) || ref.number <= 0) throw new Error("Invalid PR reference");
    return `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/pulls/${ref.number}`;
  }
  async request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    const response = await fetch(this.config.github.apiBaseUrl + path, {
      method, signal: AbortSignal.timeout(20_000),
      headers: { Authorization: `Bearer ${this.config.github.auth.token}`,
        Accept: "application/vnd.github+json", "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (!response.ok) throw new Error(`GitHub HTTP ${response.status} ${method} ${path}`);
    return await response.json() as T;
  }
  async initialize() { this.login = (await this.request<{login:string}>("/user")).login; }
  pull(ref: PrRef) { return this.request<Pull>(this.path(ref)); }
  async reviews(ref: PrRef): Promise<Review[]> {
    const all: Review[] = [];
    for (let page = 1; page <= 100; page++) {
      const batch = await this.request<Review[]>(`${this.path(ref)}/reviews?per_page=100&page=${page}`);
      all.push(...batch);
      if (batch.length < 100) return all;
    }
    throw new Error("Review pagination exceeded; approval not attempted");
  }
  approve(ref: PrRef, sha: string) {
    return this.request<Review>(this.path(ref)+"/reviews", "POST", {
      event: "APPROVE", commit_id: sha,
      body: ""
    });
  }
}
