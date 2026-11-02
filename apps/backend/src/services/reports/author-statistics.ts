import {DateTime} from "luxon";
import type {Pool} from "pg";
import type {Config} from "../../config/load.js";
import {allowed} from "../../agents/pr-approval/rules.js";
import {pullAuthor,type GitHubPort} from "../../integrations/github/client.js";

export function authorPeriod(kind:"daily"|"weekly",anchor:string) {
  const selected=DateTime.fromISO(anchor,{zone:"Asia/Shanghai"}).startOf("day");
  if(!selected.isValid) throw new Error("Invalid date");
  const start=kind==="weekly"?selected.startOf("week"):selected;
  const end=start.plus(kind==="weekly"?{weeks:1}:{days:1});
  return {start:start.toUTC().toISO()!,end:end.toUTC().toISO()!,from:start.toISODate()!,to:end.minus({days:1}).toISODate()!};
}

export async function authorStatistics(pool:Pool,kind:"daily"|"weekly",anchor:string) {
  const range=authorPeriod(kind,anchor);
  const {rows}=await pool.query(`WITH refs AS (
      SELECT DISTINCT lower(ref.owner) AS owner,lower(ref.repo) AS repo,ref.number
      FROM pr_requests r JOIN source_messages m ON m.id=r.event_id
      CROSS JOIN LATERAL jsonb_to_recordset(r.refs) AS ref(owner text,repo text,number bigint)
      WHERE r.status='identified' AND m.received_at >= $1 AND m.received_at < $2
    ), attributed AS (
      SELECT refs.*,author.author_id,author.author_login,author.author_avatar_url,author.updated_at
      FROM refs LEFT JOIN LATERAL (
        SELECT a.author_id,a.author_login,a.author_avatar_url,a.updated_at FROM pr_actions a
        WHERE lower(a.owner)=refs.owner AND lower(a.repo)=refs.repo AND a.pr_number=refs.number
          AND a.author_id IS NOT NULL
        ORDER BY a.updated_at DESC,a.id DESC LIMIT 1
      ) author ON true
    )
    SELECT author_id, (array_agg(author_login ORDER BY updated_at DESC NULLS LAST))[1] AS author_login,
      (array_agg(author_avatar_url ORDER BY updated_at DESC NULLS LAST)
        FILTER (WHERE author_avatar_url IS NOT NULL))[1] AS author_avatar_url,
      count(*)::int AS count FROM attributed
    GROUP BY author_id ORDER BY count DESC,author_id NULLS LAST`,[range.start,range.end]);
  const deleted=(await pool.query("SELECT EXISTS(SELECT 1 FROM deleted_pr_sources) AS deleted")).rows[0]?.deleted===true;
  return {kind,...range,authors:rows,total:rows.reduce((sum,row)=>sum+Number(row.count),0),historyDeleted:deleted};
}

type Cursor={owner:string;repo:string;number:number};
export async function backfillAuthors(pool:Pool,config:Config,github:Pick<GitHubPort,"pull">,cursor?:Cursor) {
  const start=cursor??{owner:"",repo:"",number:0};
  const {rows}=await pool.query(`SELECT DISTINCT lower(a.owner) AS owner,lower(a.repo) AS repo,a.pr_number AS number
    FROM pr_actions a WHERE a.author_id IS NULL AND (lower(a.owner),lower(a.repo),a.pr_number)>($1,$2,$3)
      AND NOT EXISTS(SELECT 1 FROM pr_actions known WHERE lower(known.owner)=lower(a.owner)
        AND lower(known.repo)=lower(a.repo) AND known.pr_number=a.pr_number AND known.author_id IS NOT NULL)
    ORDER BY owner,repo,number LIMIT 6`,[start.owner,start.repo,start.number]);
  let updated=0,unavailable=0,stopped=false;
  let last:Cursor|undefined=cursor;
  for(const ref of rows.slice(0,5)) {
    if(!allowed(ref,config.github.repositories)){unavailable++;last=ref;continue;}
    try {
      const author=pullAuthor(await github.pull(ref));
      if(!author){unavailable++;last=ref;continue;}
      await pool.query(`UPDATE pr_actions SET author_id=$4,author_login=$5,author_avatar_url=$6
        WHERE lower(owner)=$1 AND lower(repo)=$2 AND pr_number=$3 AND author_id IS NULL`,
        [ref.owner,ref.repo,ref.number,author.id,author.login,author.avatar]);
      updated++;last=ref;
    } catch(error) {
      if(error instanceof Error && /GitHub HTTP 404\b/.test(error.message)){unavailable++;last=ref;continue;}
      stopped=true;break;
    }
  }
  return {updated,unavailable,stopped,done:!stopped&&rows.length<=5,cursor:last??null};
}
