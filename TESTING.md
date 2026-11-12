# Testing Powercast

This guide covers testing your Powercast Alexa skill, from the Alexa Developer Console web simulator (with browser audio streaming) to speaking to your physical Echo devices.

---

## Method 2: Alexa Developer Console Web Simulator (Browser Audio)

Amazon provides a web simulator that lets you speak into your microphone or type commands, and **plays the actual podcast audio in your browser**.

### Step 1: Expose Port 3000 to HTTPS
Because Alexa requires a public HTTPS URL, use [ngrok](https://ngrok.com) or a temporary Cloudflare Tunnel:

```bash
ngrok http 3000
```
Copy your forwarding URL (e.g., `https://a1b2-c3d4.ngrok-free.app`).

### Step 2: Create the Skill in Alexa Developer Console
1. Log in to [developer.amazon.com/alexa/console/ask](https://developer.amazon.com/alexa/console/ask).
2. Click **Create Skill**:
   * **Name:** `Powercast`
   * **Primary locale:** English (US)
   * **Model:** `Custom`
   * **Hosting:** `Provision your own`
3. Click **Create Skill**.

### Step 3: Enable AudioPlayer Interface
1. In the left sidebar, click **Interfaces**.
2. Toggle **AudioPlayer** to **ON**.
3. Click **Save Interfaces**.

### Step 4: Configure the Endpoint
1. In the left sidebar, click **Endpoint**.
2. Select **HTTPS**.
3. Under **Default Region**, enter:  
   `https://YOUR-NGROK-URL.ngrok-free.app/api/alexa`
4. Under **Select SSL certificate type**, choose:  
   *"My development endpoint is a sub-domain of a domain that has a wildcard certificate from a certificate authority"*.
5. Click **Save Endpoints**.

### Step 5: Import Interaction Model (One-Click) & Build
Instead of manually typing all intents and slots, import the pre-configured model:

1. In the left sidebar, click **Interaction Model** $\rightarrow$ **JSON Editor**.
2. Select all and paste the contents of **[`models/en-US.json`](./models/en-US.json)**.
3. Click **Save Model** $\rightarrow$ **Build Model** (wait for the green success banner).

#### Key Included Intents & Interaction Rules:
* **`SelectPodcastIntent`**: `"{PodcastName}"`, `"switch to {PodcastName}"`, `"play {PodcastName}"`, `"put on {PodcastName}"`.
  * *Custom Slot Type*: `PodcastName` is backed by `PODCAST_NAME_TYPE` with built-in show names and child-friendly aliases (`Snoop and Sniffy`, `Dog Detective`, `Story Pirates`, `Pirates`, `Greeking Out`, `Smash Boom Best`). Kids can say just the show name!
* **`ListPodcastsIntent`**: `"different show"`, `"another show"`, `"switch show"`, `"list shows"`, `"what shows do you have"`.
* **`PlayLatestIntent`**: `"latest"`, `"the latest"`, `"newest"`, `"play the latest episode"`, `"play latest {PodcastName}"`.
* **`PlayEpisodeIntent`**: `"play episode {EpisodeNumber}"`, `"episode {EpisodeNumber}"`, `"play episode {EpisodeNumber} of {PodcastName}"`, `"play the episode about {SearchQuery}"`.
* **`PlayRandomIntent`**: `"random"`, `"shuffle"`, `"play a random episode"`, `"play random"`, `"play random {PodcastName}"`.
* **`WhatIsPlayingIntent`**: `"what episode is this"`, `"what is playing"`, `"how much time is left"`.
* **`LinkDeviceIntent`**: `"this echo is for {ProfileName}"`, `"link this echo to {ProfileName}"`, `"this echo belongs to {ProfileName}"`.
* **`IdentifyProfileIntent`**: `"{ProfileName}"`, `"{ProfileName} is listening"`, `"I am {ProfileName}"`, `"this is {ProfileName}"`.
* **Built-in Media Intents** (`AMAZON.PauseIntent`, `AMAZON.ResumeIntent`, `AMAZON.NextIntent`, `AMAZON.StartOverIntent`, `AMAZON.StopIntent`):
  * Alexa handles standard commands natively ("Alexa, pause", "Alexa, resume", "Alexa, next", "Alexa, start over").

### Step 6: Test in the Browser
1. Click the **Test** tab at the top.
2. In the top-left dropdown, change **Off** to **Development**.
3. Type or speak:
   > *"open powercast"*
4. Alexa will respond with voice, and when you say *"play a random episode"*, the audio player widget will appear and stream the episode directly in your browser!

---

## Method 3: Speaking to Your Physical Echo Devices

Once your skill is in **Development mode** under your Amazon account (from Method 2 above):

1. **No Publishing Required:** Any Echo device logged into the same Amazon email address automatically has access to your development skills.
2. **Start the backend:** Ensure your VPS is running (or ngrok is active if testing locally).
3. **Voice Commands Reference:**
   * **Room Pairing:** *"Alexa, tell Powercast this echo is for Nora."* (Pairs the Echo hardware ID permanently to Nora)
   * **Browse Shows:** *"Alexa, ask Powercast what podcasts do you have?"*
   * **Switch Show:** *"Alexa, tell Powercast to switch to Story Pirates."*
   * **Shuffle / Random Play:** *"Alexa, ask Powercast to play a random episode."*
   * **Latest Episode:** *"Alexa, ask Powercast to play the latest episode."*
   * **Episode by Number:** *"Alexa, ask Powercast to play episode 15."*
   * **Search by Topic:** *"Alexa, ask Powercast to play the episode about Hercules."*
   * **Track Info & Progress:** *"Alexa, ask Powercast what is playing?"*
   * **Media Controls:** *"Alexa, pause"*, *"Alexa, resume"*, *"Alexa, next"*, *"Alexa, start over"*.

Both Nora and Ruby can speak to their respective room Echoes at the same time, and both streams will play independently!
