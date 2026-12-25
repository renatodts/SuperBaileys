verified_sha: 66e76a4

# Review: AI agents send the store's product photo

**Verdict: changes needed, all in the correction after a refused photo.** Nothing serious in the send path, the storage, RLS, the guard, or the planned and retried sends.

Method: the diff and the code around it read against the plan; findings 1 to 4 proven with throwaway scripts that import the source, with a scripted model. No suite was run.

## Findings

1. **A correction that keeps the text sends the refused photo and drops the right one.** `runBotTurn`: the kept answer ignored both the refusal and the photos of the correction (criterion 7).
2. **Refused photos keep their places.** `productPhotos`: with one place left in a group, or three photos chosen, the right photo got "no more fit" (criterion 7).
3. **A photo shared by different products gets the first one's name** (criterion 2 covers only variants).
4. **The notice for a photo not sent** fired on "I did not send the photo" and missed common ways to announce one.

All four fixed in the fix pass.

## Notes

- A wrong photo is looked at only when the answer's text is checked (AD-137).
- A correction that sends a photo and says nothing ends with a person called.
- A group's places are counted when the turn starts; an answer of two messages with all the photos may pass the hour's limit by one.
- Whether a real model marks a wrong photo was not tested.
