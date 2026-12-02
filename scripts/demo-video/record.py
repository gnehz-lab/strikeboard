import json, os, subprocess, sys, time, glob, shutil, re
from playwright.sync_api import sync_playwright

ROOT = "/workspace/contests/solana-pm"
SB = f"{ROOT}/strikeboard"
URL = "http://localhost:5391/"
W, H = 1280, 800
OUT = f"{ROOT}/video-work/rec"
os.makedirs(OUT, exist_ok=True)
SCENES = json.load(open(f"{ROOT}/video-work/scenes.json"))
DUR = {k: float(subprocess.check_output(["ffprobe","-v","error","-show_entries","format=duration","-of","csv=p=0",f"{ROOT}/video-work/audio/{k}.wav"]).decode()) for k in SCENES}
OVERLAY = open(f"{ROOT}/video-work/overlay.js").read()
KEY = json.load(open(f"{SB}/keys/test-wallets/demo.json"))   # in memory only; injected into the page, never printed
WALLET_NAME = "Demo Test Wallet (devnet only)"

PROGRAM_ID = "CRzXCg7zUqb7jNzhDMQmcvaTxiYgAxJDPSEKmveeUwKf"
DISC = "Devnet technical demo. Test tokens have no value. No real-money markets."

def log(*a): print(time.strftime("%H:%M:%S"), *a, flush=True)

class Act:
    def __init__(self, pw, name, connected=False):
        self.name = name; self.events = []
        self.browser = pw.chromium.launch()
        self.ctx = self.browser.new_context(viewport={"width": W, "height": H}, record_video_dir=f"{OUT}/{name}", record_video_size={"width": W, "height": H})
        self.ctx.add_init_script("window.__STRIKEBOARD_DEMO_KEY__=%s;" % json.dumps(KEY))
        if connected:
            self.ctx.add_init_script("try{localStorage.setItem('walletName', %s)}catch(e){}" % json.dumps(json.dumps(WALLET_NAME)))
        self.ctx.add_init_script(OVERLAY)
        self.t0 = time.time()
        self.page = self.ctx.new_page()
        self.page.on("console", lambda m: log("  [console.error]", m.text[:160]) if m.type == "error" and "WebSocket" not in m.text and "Failed to load resource" not in m.text else None)
    def now(self): return time.time() - self.t0
    def scene(self, key, actions=None, caption=None, min_pad=0.5):
        start = self.now()
        self.events.append((key, start))
        self.page.evaluate("t=>window.__cap(t)", caption if caption is not None else SCENES[key])
        log(f"[{self.name}] scene {key} @ {start:.1f}s (narr {DUR[key]:.1f}s)")
        if actions: actions()
        left = start + DUR[key] + min_pad - self.now()
        if left > 0: self.page.wait_for_timeout(int(left * 1000))
    def move(self, loc, steps=28):
        loc.scroll_into_view_if_needed()
        bb = loc.bounding_box()
        self.page.mouse.move(bb["x"] + bb["width"]/2, bb["y"] + bb["height"]/2, steps=steps)
        self.page.wait_for_timeout(300)
    def click(self, loc):
        self.move(loc); loc.click(); self.page.wait_for_timeout(250)
    def finish(self):
        self.page.wait_for_timeout(300)
        self.ctx.close(); self.browser.close()
        vids = glob.glob(f"{OUT}/{self.name}/*.webm")
        shutil.move(vids[0], f"{OUT}/{self.name}.webm")
        json.dump(self.events, open(f"{OUT}/{self.name}.events.json", "w"))
        log(f"act {self.name} done, {self.now():.1f}s")

def title_card(sub):
    return f"""<h1>Strike<span>Board</span></h1><h2>{sub}</h2><div class="disc">{DISC}</div>
    <div class="small">Solana + Pyth &nbsp;·&nbsp; fully collateralized &nbsp;·&nbsp; no leverage, no funding, no liquidation</div>"""

def run(prep):
    market = prep["market"]
    q = f'a.card.market[href$="{market}"]'
    with sync_playwright() as pw:
        # ---------------- Act 1: intro, markets, how it works, connect, buy YES ----------------
        a = Act(pw, "act1"); p = a.page
        p.goto(URL)
        p.evaluate("h=>window.__card(h)", title_card("Short-duration crypto price markets"))
        a.scene("s1", caption=DISC)
        p.wait_for_selector("a.card.market", timeout=60000); p.wait_for_selector(q, timeout=30000)
        p.evaluate("()=>window.__card('')")
        def s2():
            p.wait_for_timeout(1200)
            for i in range(3):
                a.move(p.locator("a.card.market").nth(i), steps=30)
            a.move(p.locator(q), steps=30)
        a.scene("s2", s2)
        def s3():
            a.move(p.locator("text=How it works").first, steps=30)
            p.wait_for_timeout(600)
            p.mouse.wheel(0, 300); p.wait_for_timeout(1500)
        a.scene("s3", s3)
        def s4():
            p.evaluate("()=>window.scrollTo({top:0,behavior:'smooth'})"); p.wait_for_timeout(700)
            a.click(p.locator("button.wallet-adapter-button").first)
            p.wait_for_timeout(900)
            a.click(p.locator(".wallet-adapter-modal-list >> text=Demo Test Wallet").first)
            p.wait_for_timeout(1200)
            a.click(p.locator(q))
            p.wait_for_selector("button.btn.big.yes", timeout=30000); p.wait_for_timeout(1200)
            a.click(p.locator("button.btn.big.yes"))
            p.wait_for_selector(".toast.ok", timeout=60000); p.wait_for_timeout(2500)
        a.scene("s4", s4)
        a.finish()
        # ---------------- Act 2: create a market in the UI ----------------
        a2 = Act(pw, "act2", connected=True); p = a2.page
        p.goto(URL); p.wait_for_selector("a.card.market", timeout=60000); p.wait_for_timeout(1500)
        def s5():
            a2.click(p.locator("nav >> text=Create"))
            p.wait_for_selector("main select", timeout=20000)
            for _ in range(40):
                if p.locator("main input").first.input_value(): break
                p.wait_for_timeout(500)
            p.wait_for_timeout(800)
            a2.move(p.locator("main input").first)
            p.locator("main select").nth(1).select_option("5"); p.wait_for_timeout(700)
            for i, v in ((1, "0.005"), (2, "0.005")):
                a2.click(p.locator("main input").nth(i)); p.locator("main input").nth(i).fill(v); p.wait_for_timeout(300)
            a2.click(p.locator("button.btn.big", has_text="Create market"))
            p.wait_for_selector(".toast.ok", timeout=60000); p.wait_for_timeout(2000)
        a2.scene("s5", s5)
        a2.finish()
        # ---------------- wait: market expired and an in-window Pyth update exists ----------------
        target = prep["expiryTs"] + 50
        while time.time() < target: time.sleep(2)
        log("act3 start; seconds after expiry:", int(time.time() - prep["expiryTs"]), " window left:", int(prep["windowEnd"] - time.time()))
        # ---------------- Act 3: settle, claim, double claim, wrap up ----------------
        a3 = Act(pw, "act3", connected=True); p = a3.page
        p.goto(URL); p.wait_for_selector(q, timeout=60000); p.wait_for_timeout(800)
        def s6():
            p.wait_for_timeout(800)
            a3.click(p.locator(q))
            p.wait_for_selector("button:has-text('Settle with Pyth')", timeout=30000); p.wait_for_timeout(1500)
            a3.click(p.locator("button:has-text('Settle with Pyth')"))
            p.wait_for_selector("text=Settled price", timeout=90000); p.wait_for_timeout(1500)
        a3.scene("s6", s6)
        def s7a():
            a3.click(p.locator("nav >> text=Portfolio"))
            p.wait_for_selector("button.btn:has-text('Claim')", timeout=40000); p.wait_for_timeout(1200)
            a3.click(p.locator("button.btn:has-text('Claim')").first)
            p.wait_for_selector(".toast.ok", timeout=60000); p.wait_for_timeout(1200)
        a3.scene("s7a", s7a)
        def s7b():
            a3.click(p.locator("a.q").first)
            p.wait_for_selector("button:has-text('try claiming again')", timeout=30000); p.wait_for_timeout(800)
            a3.click(p.locator("button:has-text('try claiming again')"))
            p.wait_for_selector(".toast.err", timeout=40000); p.wait_for_timeout(2500)
        a3.scene("s7b", s7b)
        table = """<h1 style="font-size:46px">Safety checks <span>enforced on-chain</span></h1>
        <table><tr><th>Threat</th><th>Defence</th></tr>
        <tr><td>Forged price account</td><td>Owner must be an official Pyth receiver; fully verified</td></tr>
        <tr><td>Stale / early price</td><td>publish_time inside [expiry, expiry + window]</td></tr>
        <tr><td>Noisy price</td><td>Confidence interval ≤ 1% of price</td></tr>
        <tr><td>Double claim / wrong signer</td><td>AlreadyClaimed · PDA + signer checks</td></tr>
        <tr><td>Nobody settles</td><td>Void after grace → every stake refunded</td></tr></table>
        <div class="small"><span class="ok">34 integration tests + 7 unit tests passing</span> · verified end-to-end on devnet incl. void + refund</div>"""
        def s8():
            p.evaluate("h=>window.__card(h)", table)
        a3.scene("s8", s8, caption="Settle, claim, void + refund: all verified on devnet")
        def s9():
            p.evaluate("h=>window.__card(h)", title_card("Short, simple, oracle-settled price markets") + f'<div class="small">Program {PROGRAM_ID} (devnet)</div>')
        a3.scene("s9", s9, caption=DISC, min_pad=2.5)
        href = None
        try:
            href = p.locator(".toast a[href*='explorer.solana.com']").first.get_attribute("href", timeout=1000)
        except Exception:
            pass
        a3.finish()
        if href and "cluster=devnet" in href:
            try:
                log("explorer shot", href.split("/tx/")[-1][:20], "...")
                ex = Act(pw, "explorer")
                # hide cursor/captions chrome: still show disclaimer caption
                ex.page.goto(href, timeout=25000, wait_until="domcontentloaded")
                ex.page.wait_for_timeout(1500)
                # if a soft challenge appears, skip
                title = ex.page.title()
                if "explorer" not in title.lower() and "transaction" not in title.lower() and "solana" not in title.lower():
                    raise RuntimeError("unexpected explorer title: " + title)
                ex.page.evaluate("t=>window.__cap(t)", "The same transaction on Solana Explorer (devnet).")
                ex.page.wait_for_timeout(4500)
                ex.finish()
            except Exception as e:
                log("explorer shot skipped:", e)
                # leave any partial rec/explorer dir; compose will ignore if no webm

if __name__ == "__main__":
    prep = json.loads(sys.argv[1])
    run(prep)
