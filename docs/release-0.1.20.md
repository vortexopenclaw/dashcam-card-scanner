# Dashcam Card Scanner 0.1.20

- Vantrue Always On Video (AOV) clips are recognized by how long they took to record and are labeled in the sample list. This includes clips that switch to normal speed after an impact.
- AOV is now a parking mode choice for Vantrue cameras, with 1 and 0.5 frames per second (1 and 2 seconds per frame).
- Vantrue E1 Pro S startup and manual clips are now recognized.

Also included, because 0.1.19 was never published:

- You can now save a prepared report after the card has been ejected. The app still refuses to save onto a camera card.
- When the submission server is unavailable, the app says so and asks you to try again, instead of saying the report format wasn't accepted.
- Error reports now remove whole user and drive names, including names with spaces.
- Cards that don't match a known camera scan with less work.
- DDPAI cards with many full log files can be identified automatically.
- Cards recorded with more than one channel setup (for example, 1CH and 3CH) can be submitted without sorting clips by hand. The app matches sampled clips to your recording setups by how many channels were recorded together, and you can change any match.
- If a report can't be prepared, the message now says what to fix, such as a recording setup with no clips assigned.
- Clicking **Add recording setup** for the first time opens two setups, both filled in with the settings you already entered. Choose the channel count for the second and change whatever was different.
- If two setups have the same channel count (for example, you only changed the parking mode), enter when you switched and the app sorts the clips by recording time. The switch time isn't included in the report.
