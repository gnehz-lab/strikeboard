import json, subprocess, os
R="/workspace/contests/solana-pm/video-work"
os.makedirs(f"{R}/seg", exist_ok=True)
for act in ["act1","act2","act3"]:
    ev=json.load(open(f"{R}/rec/{act}.events.json"))
    vdur=float(subprocess.check_output(["ffprobe","-v","error","-show_entries","format=duration","-of","csv=p=0",f"{R}/rec/{act}.webm"]).decode())
    ins=["-i",f"{R}/rec/{act}.webm"]; fl=[]; mix=[]
    for i,(k,t) in enumerate(ev):
        ins+=["-i",f"{R}/audio/{k}.wav"]
        ms=int((t+0.15)*1000)  # small lead for recording start lag
        fl.append(f"[{i+1}:a]aresample=44100,adelay={ms}|{ms}[a{i}]"); mix.append(f"[a{i}]")
    fl.append("".join(mix)+f"amix=inputs={len(ev)}:normalize=0,apad[aout]")
    cmd=["ffmpeg","-y","-v","error",*ins,"-filter_complex",";".join(fl),"-map","0:v","-map","[aout]",
         "-vf","fps=30,format=yuv420p","-c:v","libx264","-preset","medium","-crf","20","-c:a","aac","-b:a","160k","-ar","44100","-t",f"{vdur:.3f}",f"{R}/seg/{act}.mp4"]
    subprocess.check_call(cmd); print(act,vdur)
open(f"{R}/seg/list.txt","w").write("".join(f"file '{R}/seg/{a}.mp4'\n" for a in ["act1","act2","act3"]))
os.makedirs("/workspace/contests/solana-pm/submission-draft/video",exist_ok=True)
subprocess.check_call(["ffmpeg","-y","-v","error","-f","concat","-safe","0","-i",f"{R}/seg/list.txt","-c:v","libx264","-preset","medium","-crf","20","-pix_fmt","yuv420p","-c:a","aac","-b:a","160k","-movflags","+faststart","/workspace/contests/solana-pm/submission-draft/video/strikeboard-demo.mp4"])
