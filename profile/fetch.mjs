// Reads public GitHub data for the profile cards and saves it to profile/data/github.json.
// Needs GITHUB_TOKEN. Without one it prints a note and exits cleanly, and the cards use sample data.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(await readFile(join(DIR, 'config.json'), 'utf8'));
const token = process.env.GITHUB_TOKEN;

if (!token) {
  console.log('fetch: no GITHUB_TOKEN set, skipping. The cards will use sample data.');
  process.exit(0);
}

async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      authorization: `bearer ${token}`,
      'content-type': 'application/json',
      'user-agent': 'profile-cards'
    },
    body: JSON.stringify({ query, variables })
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  const json = await res.json();
  if (json.errors) throw new Error(`GitHub API: ${JSON.stringify(json.errors)}`);
  return json.data;
}

const login = config.username;

const base = await gql(
  `query($login: String!) {
    user(login: $login) {
      followers { totalCount }
      pullRequests { totalCount }
      issues { totalCount }
      contributionsCollection {
        contributionYears
        contributionCalendar {
          totalContributions
          weeks { contributionDays { date contributionCount contributionLevel } }
        }
      }
    }
  }`,
  { login }
);
const user = base.user;
if (!user) throw new Error(`No GitHub user called ${login}`);

// Commits across every year the account has contributions (the API allows one year per query).
let commits = 0;
for (const year of user.contributionsCollection.contributionYears) {
  const y = await gql(
    `query($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) { contributionsCollection(from: $from, to: $to) { totalCommitContributions } }
    }`,
    { login, from: `${year}-01-01T00:00:00Z`, to: `${year}-12-31T23:59:59Z` }
  );
  commits += y.user.contributionsCollection.totalCommitContributions;
}

// Public, non-fork repos you own: count, stars and language sizes.
let repos = 0;
let stars = 0;
const languages = new Map();
let cursor = null;
do {
  const page = await gql(
    `query($login: String!, $cursor: String) {
      user(login: $login) {
        repositories(first: 100, after: $cursor, ownerAffiliations: OWNER, privacy: PUBLIC, isFork: false) {
          totalCount
          pageInfo { hasNextPage endCursor }
          nodes {
            stargazerCount
            languages(first: 20, orderBy: { field: SIZE, direction: DESC }) {
              edges { size node { name color } }
            }
          }
        }
      }
    }`,
    { login, cursor }
  );
  const conn = page.user.repositories;
  repos = conn.totalCount;
  for (const repo of conn.nodes) {
    stars += repo.stargazerCount;
    for (const { size, node } of repo.languages.edges) {
      const prev = languages.get(node.name) ?? { name: node.name, color: node.color, size: 0 };
      prev.size += size;
      languages.set(node.name, prev);
    }
  }
  cursor = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
} while (cursor);

const days = user.contributionsCollection.contributionCalendar.weeks
  .flatMap((w) => w.contributionDays)
  .map((d) => ({ date: d.date, count: d.contributionCount, level: d.contributionLevel }));

const out = {
  login,
  fetchedAt: new Date().toISOString(),
  totals: {
    commits,
    pullRequests: user.pullRequests.totalCount,
    issues: user.issues.totalCount,
    stars,
    repos,
    followers: user.followers.totalCount
  },
  calendar: {
    total: user.contributionsCollection.contributionCalendar.totalContributions,
    days
  },
  languages: [...languages.values()].sort((a, b) => b.size - a.size)
};

await mkdir(join(DIR, 'data'), { recursive: true });
await writeFile(join(DIR, 'data', 'github.json'), JSON.stringify(out, null, 2) + '\n');
console.log(
  `fetch: saved ${days.length} days, ${commits} commits, ${repos} repos, ${languages.size} languages to profile/data/github.json`
);
