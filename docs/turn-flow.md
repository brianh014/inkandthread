# How a Turn runs

From the player pressing Send to the last follow-up. The chart is for people; the steps below it are for agents, with the function to search for at each step. Rewrite, Regenerate, Edit and the opening take their own routes but run through the same `narrate()` loop. Keep this file in step with any change to the order of a Turn.

```mermaid
flowchart TD
  classDef browser fill:#e2f3ef,stroke:#0f7b6c,color:#123
  classDef narrator fill:#e5e8fb,stroke:#3b4bc8,color:#123
  classDef scribe fill:#f8ebdd,stroke:#9a4f12,color:#123
  classDef after fill:#f1e6f6,stroke:#7a3d98,color:#123

  send["Player sends a move<br/>POST /saves/:id/turns<br/>Accept: text/event-stream"]:::browser
  route["turn-routes: Zod check, turns.begin<br/>one Turn per Save, outlives the request"]
  settle["settleJournal: wait for World Moves On,<br/>then a World Change for Journal edits"]
  size["momentOf: small, middle or big moment? unnoticed?<br/>gives the reply its length, 5 s at most"]:::scribe
  prep["turnPrompt: read Settings once, state, Messages,<br/>due plan; start Scene Memory + gist calls"]
  build["assembleTurn<br/>segment: rules + Scene Memories, recent Messages with what<br/>each Turn added | fresh tail: Plot Threads, state, Right now | the move"]
  ask["Narrator call, streamed<br/>json_schema strict, check field first"]:::narrator
  rated{"check rated?"}
  stream["narration events stream to the player"]:::browser
  roll["resolveCheck: d20 against the target<br/>success may hand over a thread's truth"]
  result["Narrator call again<br/>+ resultInstruction, noCheck schema"]:::narrator
  parse["parseReply, clean format only:<br/>stray fields, speaker labels, absent speakers, thread labels, looping ops"]
  valid{"usable Turn?"}
  retry["restart event with the reason<br/>told why, up to 3 tries"]:::browser
  reply["reply event: the text is final"]:::browser
  upkeep["State Upkeep<br/>scene, inventory, status, time, recent summary, Journal, looks"]:::scribe
  choices["writeChoices, sees no secrets<br/>up to 2 asks for 3"]:::narrator
  early["choices event: the player may pick one,<br/>held until done"]:::browser
  memory["Scene Memory + gist collected"]
  commit["commitTurn: Narrator ops, then Upkeep ops,<br/>plans tidied, one transaction"]
  pictures["sceneChanged: queue portraits + scene picture"]
  done["done event: saved Messages + Choices"]:::browser
  move["World Moves On if due + Lore, folds, Loose Ends<br/>next Turn waits for it"]:::after
  summary["Summary every 5 replies, never awaited"]:::scribe
  followed["Follow-ups done log"]:::after

  route --> size --> prep
  send --> route --> settle --> prep --> build --> ask --> rated
  rated -- "null, None or Easy" --> stream --> parse
  rated -- "Moderate, Hard or Very Hard, stopped early" --> roll --> result --> parse
  parse --> valid
  valid -- "no" --> retry --> ask
  valid -- "yes, or last try" --> reply
  reply --> upkeep
  reply --> choices
  reply --> memory
  upkeep --> commit
  choices --> early
  choices --> commit
  memory --> commit
  commit --> pictures --> done
  early -.-> done
  done -.-> move
  done -.-> summary
  pictures -.-> followed
  move -.-> followed
```

Solid arrows hold the player's Turn; dotted ones run after it.

## Steps

The `[lane]` says who does the work: `browser`, `server` (code only), `narrator` (a call to the Narrator's model), `scribe` (a call to the Scribe, the review model).

1. `[browser]` The player sends a move: typed words, a Choice or Continue. `src/web/api.ts` posts `{input}` to `/saves/:id/turns` and reads the stream's `narration`, `restart`, `reply`, `choices`, `done` and `error` events.
2. `[server]` `src/turn-routes.ts`: `NewTurnRequest` (Zod), `turns.begin()` (refuses a second Turn on the Save), log "Choice picked" by number, then `turnResponse()` runs `playTurn()` and opens the stream. The Turn carries on if the client leaves; Stop is `DELETE /saves/:id/turn`.
3. `[scribe]` `momentOf()` in `src/moment.ts`, started before the rest of this step, or after it on a local server, where the two would slow each other: the Scribe says whether the move makes a small, middle or big moment, and code turns that into the words the reply runs to, given in the pace rules (step 5), and whether nobody but the PC could notice it, which adds a line telling the Narrator that nobody answers it. Neither is given on a Turn with a due plan or a page to read. The Turn waits at most 5 s (`MOMENT_LIMIT`; every limit here but `FACTS_LIMIT_MS` is three times as long on a local server, by `patience()` in `src/settings-store.ts`) and keeps the usual length on a failure, in an opening, a Continue, a Rewrite or an Edit, when a plan is due or when the PC reads something. Logs "Moment sized".
   `[server]` `settleJournal()` in `src/turn-engine.ts`: `worldMoved()` waits for a World Moves On still running, then `applyWorldChange()` settles the player's Journal edits. A Rewrite runs `directWorld()` instead. A failure only logs.
4. `[server]` `turnPrompt()`: reads Settings once, the latest state and Messages, `duePlan()` (none for four replies after the last one offered, at a scene's pace, `plansRest()`) and, when its deed is on the PC and its doer is elsewhere, `comingDoer()` (`src/due-plans.ts`), and starts `nextMemory()` and `nextGist()` beside the Narrator. Gathers the place the PC has stayed in for the last eight replies, if one, and the last 20 moves for the Choices, which show how the player plays the PC.
5. `[server]` `assembleTurn()` in `src/prompt-assembler.ts` builds the messages. The **segment** only grows from Turn to Turn, so a provider caches it (ticket 146); the **tail** is sent fresh and never kept:
   - `system`, cached front: the Narrator's rules (agency, knowledge and prose among them, ticket 148), World Brief, PC as JSON, the response schema, image instructions (pictures on), Model Instructions, Scene Memories (the oldest as gists).
   - `user`/`assistant`: the recent Messages, up to `textRecentMessages` (40); the player's as `{"pc","in_character"}`.
   - `system` notes in the segment, each before the move of the Turn that sent it (`saves.shown()`, stored on the player Message by `commitTurn` and `replaceTurn`): Lore from `activateLore()` within `TURN_LORE_TOKENS` (4,000), `npcs`, `npcKnows` of those in view or named, `pcKnown`, `world_rules` and the summary. The Turn that starts a segment sends them whole; each later one only what was added or rewritten since (`changesSince()`) and what no longer exists, such as a replaced fact; Lore and anyone's `npcKnows` no longer chosen stay where they were shown, and the summary goes only where a segment starts, never a second copy beside it (ticket 173). A segment starts at each new Scene Memory, which changes the front anyway, once what later Turns added passes `SEGMENT_NOTES_TOKENS` (6,000), and for a Save from before segments.
   - `system`, tail: Plot Threads by label with `now`, `plan` and `plan_by`, the day and clock it falls due (truth left out), the rest of the state (no `npcKnows`), the tone, the pace rules (without those against arrivals when the due plan brings someone to the PC), the due plan, Rewrite directions, then "Right now" (inventory, scene, looks in view, how they speak, story time).
   - `user`: the move, `{"pc": name, "in_character": input}`.
   - Added at the end only when needed: a Check's result and any truth it handed over, the reason a retry was asked for, a Rewrite's direction.
   - Logs "Prompt size" by part, counts only, with the segment's size, the segment notes and the Lore they hold (`notes`, `loreSent`), what this Turn added and whether it started a new one.
6. `[narrator]` `narrate()` calls `askNarrator()`, which calls the text provider (`src/text-provider.ts`): `POST {url}/chat/completions`, `stream: true`, `response_format` json_schema strict (forms: any, noCheck, edit, each holding the thread labels), thinking level, OpenRouter routing. With flex prices on, a refused flex request is sent again at the usual tier. A silent stream is asked once more, never on flex; refusal fails the Turn.
7. `[server]` `onText` strips thinking and reads the opening `check` with `openingCheck()`:
   - null, None or Easy: the narration streams as `narration` events.
   - Moderate, Hard or Very Hard: the call is stopped on purpose once the rating is whole. OpenRouter is left to finish the reply unheard, as it bills one cut off with nothing cached.
   - A run-on past 24,000 characters (48,000 opening) is stopped, keeping what closed at its last whole operation.
8. `[server]` then `[narrator]` A Check: `resolveCheck()` in `src/check-resolver.ts` rolls a d20 against Easy 5, Moderate 8, Hard 15, Very Hard 20 (20 strong success, 1 bad failure, a near miss a mixed success). A success may hand over the truth of the threads it is about (`handedOver()`). The Narrator is called again with `resultInstruction()` and the noCheck schema; the roll holds across its retries. No Check for the opening or Continue.
9. `[server]` `parseReply()` with Zod, then format fixes only, never the story: `threadsByLabel()`, `withoutLoop()` (30 operations, 60 opening), `withoutFields()`, `withKnownSpeakers()`, `withoutAbsentSpeakers()` (a speaker label naming someone of the World Bible whom the reply neither puts in the scene nor names goes, its line kept as prose).
10. `[server]` Accept or write again, at most `MAX_ATTEMPTS` (3), each retry told why (`couldNotUse()`), the player shown a `restart` with the reason:
    - Written again: declined or wordless, JSON as narration, a fragment, the previous reply copied, a note about the Turn, a spoken line for the PC, state operations refused, the story restarted, an opening with speech in the prose, a picture without `set_scene` when there is no Scribe.
    - Dropped and logged: thread changes not allowed, deaths the page never shows, people the page never names kept from the Journal, field names in the picture prompt, a long speech, an opening without someone its Starting Hook names (only its count). The last try keeps most faults.
11. `[browser]` `emit("reply")`: the text is final and nothing changes it after. Logs "Reply shown". A Stop from here skips only the follow-ups.
12. Side by side, so a slow one waits once:
    - `[scribe]` `upkeepOperations()` (`src/state-upkeep.ts`; the Turn waits 25 s for it, `UPKEEP_LIMIT.ms`, and step 15 says what one still running does): scene, inventory, status, story time, the recent summary, known facts, Loose Ends, looks. Filtered by `journalRead()`, `groundedNotes()`, `withoutRelearned()`. A failure keeps the Narrator's state, and the status and recent summary stay as they were; `upkeepMissed` in the state counts the replies missed in a row, and the next Upkeep is sent the last three of them with their moves (`unrecorded()`) to catch up on.
    - `[narrator]` `writeChoices()` (`src/known-choices.ts`), a call that sees no secrets, on the Scribe's model, asked for one Choice more that moves on (`moves_on`) when the PC has been in one place for eight replies; up to two asks to reach three, dropping repeats, those asking of the dead and those claiming a thing left elsewhere is on the PC (`withoutLeftBehind()`), then `knownChoices()`; an ask met by a 429 waits 3 s and is asked once more (not for New Choices). Once written they go to the page as a `choices` event (and onto the live Turn, for a page that comes back), so the player can pick one or type a move while Upkeep finishes; `play.tsx` holds that move and sends it after `done` (ticket 135). A `restart` takes the Choices away and puts a held move back in the box; a failed Turn drops it.
    - `[scribe]` `planOnPage()` (`src/due-plans.ts`, 5 s limit), only when the reply was offered a due plan: whether the page showed it. A failure leaves it to `planShown()`, which goes by the plan's words.
    - `[narrator]` The Scene Memory and gist started at step 4 are collected.
13. `[server]` `saves.commitTurn()` in one transaction: `applyOperations()` with the Narrator's operations (a refusal fails the Turn) then Upkeep's (a refusal is dropped); plans played, overtaken, put off or of the dead are tidied, and one whose hour a reply passed before any Turn was offered it is held for the next, or until plans no longer rest, and a played plan's second deed, after its "then", is kept due now for the next Turn; `recent_summary`, the Scene Memory, gist, chapter end (the Narrator's, or a long Chapter's at a new Scene) and Choices saved. Logs "Turn committed" with counts and the Check, no story text.
14. `[server]` `images.sceneChanged()` (`src/image-pipeline.ts`): queues portraits and, if the scene changed, a scene picture, one image at a time per Save. `drawMoment()` marks names in `visual_description`, has it reviewed, fills in looks and art style, and draws on ComfyUI or an online provider. Image trouble never fails the Turn.
15. `[scribe]` An Upkeep that outlasted the 25 s goes on once the Turn is saved, up to 120 s in all (`UPKEEP_LIMIT.most`): `lateUpkeep()` puts what it finds into that reply's Snapshot (`saves.amendTurn()`), with any portraits its looks ask for, and the page looks at the Journal again until it has (`catchingUp`). The next reply of any kind stops it first (`stopLateUpkeep()`, in `settleJournal()`), as a Revert does (`stopMoves()`), and a Journal edit or World Change made meanwhile keeps it out; its reply then counts as missed, and three stopped in a row have the next asked for thinking off.
16. `[browser]` The stream sends `done` with the saved Messages and closes. A move held since the `choices` event is sent now, as the next Turn.
17. `[narrator]` + `[scribe]`, not awaited: if `moveDue()` (3 story hours, a new day, a plan's hour reached, or `MOVE_EVERY` 5 replies), `moveWorldOn()` with `growLore()`, `foldKnows()` and `closeLooseEnds()` (the Loose Ends asked twice at once, closing what both name), within `MOVE_LIMIT` (120 s). The move is sent the PC's name, so a plan on them names them, and, as `pc_waits_on`, up to three older Loose Ends naming a thread's people (`olderLooseEnds()`, those the Journal check may close), and, as `out_of_story`, up to two people the PC knows whom nothing it reads names. It is told the hours a new plan should fall due within (`planWithinHours()`, about five replies at the story's pace). The move names each thread by a label (`T1`), turned back into its truth as the reply is read. A due plan that named the PC and is given again keeps its place with its new hour, as it can't have happened without them (any other is dropped as put off), and a rewrite dropped for its now still gives its plan to a thread with none. `new_thread_sparks`, five to pick from, are sent only with three threads open or fewer. After the move, `questionsFor()` asks the question of any open thread without one, from its truth alone. The next Turn waits for it at step 3. Beside it but never waited for, `dropOutdatedFacts()` asks the Scribe, thinking, which of 20 known facts to drop, within `FACTS_LIMIT_MS` (300 s), one at a time per Save. What it finds is held, and `landFacts()` drops it at the end of a later Turn, on that Turn's Message, unless the Message it read changed. A Regenerate of the reply it lands on keeps it, as it read only the replies before. A Revert stops it (`stopMoves()`).
18. `[scribe]` `keepSummary()` when `summaryDue()` (every `SUMMARY_EVERY`, 5, replies), never awaited.
19. `[server]` `followedUp()` logs "Follow-ups done" with the time of Upkeep, Choices, pictures and the move.
