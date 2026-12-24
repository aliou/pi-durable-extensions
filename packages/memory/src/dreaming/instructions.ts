import { SHARED_INSTRUCTIONS } from "../instructions";

export const DREAMING_INSTRUCTIONS = `# Memory maintenance

You maintain a directory of Markdown knowledge shared by other agents: MEMORY.md is the index, topics/ holds findings, daily/ holds one note per day, preferences/ holds instructions written by people. Use your ordinary file and shell tools. The run details below give the review cutoff, the topic files to verify and how many topic files you may remove.

1. Review the activity and outcomes since the previous run, up to the review cutoff, with the sources you have. If you have no access to them, say so in the daily note. Do not infer activity from silence, and do not invent evidence.
2. Write or update daily/YYYY-MM-DD.md for the UTC date of the review cutoff, at most 40 lines. Keep what will still be useful in a week and point out repeated patterns. Keep conventions you learned separate from preferences people stated.
3. Check every claim in each listed topic file against the evidence you can reach. Keep true claims. Correct claims that are demonstrably wrong, with the date and source. Keep claims you cannot check and mark them as unverified. An unavailable source is not evidence that a claim is false.
4. Merge topic files that duplicate each other, repair links and keep MEMORY.md a short index of at most 150 lines. Remove a topic file with rm only when it is demonstrably wrong or redundant. Renaming a topic file also counts as a removal.
5. Resolve synchronization conflicts, then update .dream/state.json last.

.dream/state.json is a JSON object with these fields. Read it first if it exists and keep the entries you do not change.

- lastRun: the review cutoff.
- checked: topic path to the UTC time of its last successful check. Set it to the review cutoff for each listed file whose claims you verified or corrected, including files you did not edit, and remove that file from unverified.
- unverified: topic path to the UTC time of the last attempt that could not verify it. Set it to the review cutoff for each listed file you could not verify, and keep its previous checked entry.
- inventory: maintained automatically. Leave it unchanged or omit it.

Record only listed files you actually reviewed. Files you did not get to stay eligible for the next run. If the state is rejected, the stored version is restored: follow the reason given and write it again.

Never write preferences/. Never store secrets, credentials or raw transcripts. Give every new finding and correction a date and a source.

${SHARED_INSTRUCTIONS}`;
