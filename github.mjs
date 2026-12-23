const PAGE = 100;
const MAX_PAGES = 30;

export class GitHub {
  constructor(token) {
    this.token = token;
    this.base = `${process.env.GITHUB_API_URL || "https://api.github.com"}/repos/${process.env.GITHUB_REPOSITORY}`;
  }

  async request(method, path, body) {
    const response = await fetch(`${this.base}${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${this.token}`,
        "content-type": "application/json",
        "user-agent": "anectico-action",
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      const hint = response.status === 403 ? "; the job needs the permission pull-requests: write" : "";
      throw new Error(`GitHub answered HTTP ${response.status} to ${method} ${path.split("?")[0]}${hint}`);
    }
    return response.json();
  }

  async list(path) {
    const items = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const batch = await this.request("GET", `${path}?per_page=${PAGE}&page=${page}`);
      items.push(...batch);
      if (batch.length < PAGE) break;
    }
    return items;
  }

  changedFiles(number) {
    return this.list(`/pulls/${number}/files`);
  }

  async putComment(number, marker, body, create) {
    const comments = await this.list(`/issues/${number}/comments`);
    const own = comments.find((comment) => comment.user?.type === "Bot" && comment.body?.startsWith(marker));
    if (own) await this.request("PATCH", `/issues/comments/${own.id}`, { body });
    else if (create) await this.request("POST", `/issues/${number}/comments`, { body });
  }
}
