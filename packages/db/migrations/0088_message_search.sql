-- Search of what was said (125-inbox-search doors 1 and 2, AD-146). Only functions here: the index
-- `messages_search_idx` is built by `ensureSearchIndex` after the api starts, with no table locked.

-- The words of a text: no case, no accents, one space between them. Names are written with their schema,
-- as an index needs. The text is cut first: a message of any size must be stored.
CREATE FUNCTION search_words(t text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT pg_catalog.btrim(pg_catalog.regexp_replace(
    pg_catalog.regexp_replace(
      pg_catalog.lower(pg_catalog.normalize(pg_catalog.left(t, 16000), 'NFKD')), '[\u0300-\u036f]', '', 'g'),
    '[^[:alnum:]]+', ' ', 'g')) $$;
--> statement-breakpoint
-- What a message is found by: its words, and one word for its workspace, which nobody can type (`:`).
-- Not by `to_tsvector`, whose parser reads a code like "1e5a" as a number and a letter.
-- A change here needs an index with another name.
CREATE FUNCTION message_search(workspace uuid, t text, payload jsonb) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT pg_catalog.array_to_tsvector(ARRAY[':' || workspace::text] || ARRAY(
    SELECT pg_catalog.left(w, 200) FROM pg_catalog.unnest(pg_catalog.string_to_array(public.search_words(
      coalesce(t, '') || ' ' || coalesce(payload->>'caption', '')
      || ' ' || coalesce(payload #>> '{media,fileName}', '')
      || ' ' || coalesce(payload #>> '{transcript,text}', '')), ' ')) w
    WHERE w <> '')) $$;
--> statement-breakpoint
-- The newest message with all the words, for each conversation, newest first. It runs as the owner because
-- row level security keeps PostgreSQL from using the index, so it asks `app_workspace_ids()` itself, and
-- gives ids and times only: who calls reads the rows under row level security.
CREATE FUNCTION search_messages(words text, before_at timestamptz, before_id uuid, max_rows integer)
  RETURNS TABLE (conversation_id uuid, message_id uuid, at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET jit = off
  AS $fn$
    WITH typed AS MATERIALIZED (
      SELECT (
        (SELECT string_agg(quote_literal(':' || w::text), ' | ') FROM unnest(app_workspace_ids()) w)::tsquery
        && (SELECT string_agg(quote_literal(x) || ':*', ' & ')
            FROM unnest(string_to_array(nullif(search_words(words), ''), ' ')) x)::tsquery
      ) AS q
    ), hits AS MATERIALIZED (
      SELECT m.conversation_id, max(m.created_at) AS at
      FROM messages m
      WHERE m.deleted_at IS NULL AND m.kind <> 'event'
        AND message_search(m.workspace_id, m.text, m.payload) @@ (SELECT q FROM typed)
        AND m.workspace_id = ANY (app_workspace_ids())
      GROUP BY m.conversation_id
    ), page AS (
      SELECT h.conversation_id, h.at FROM hits h
      WHERE before_at IS NULL OR (h.at, h.conversation_id) < (before_at, before_id)
      ORDER BY h.at DESC, h.conversation_id DESC
      LIMIT max_rows
    )
    SELECT p.conversation_id, f.id, p.at
    FROM page p
    CROSS JOIN LATERAL (
      SELECT m.id FROM messages m
      WHERE m.conversation_id = p.conversation_id AND m.created_at = p.at
        AND m.deleted_at IS NULL AND m.kind <> 'event'
        AND message_search(m.workspace_id, m.text, m.payload) @@ (SELECT q FROM typed)
      ORDER BY m.id DESC LIMIT 1
    ) f
    ORDER BY p.at DESC, p.conversation_id DESC
  $fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION search_messages(text, timestamptz, uuid, integer) FROM PUBLIC;
