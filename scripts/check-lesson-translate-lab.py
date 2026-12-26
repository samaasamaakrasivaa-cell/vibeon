# Run from the pinned lab checkout. See docs/ai/lesson-translate.md.
# Only the app feature flag is added. Keep the pinned lab's mock provider and isolation checks.
import os,sys,signal
sys.path.insert(0,'scripts/agent-lab')
import run
os.umask(0o077)
signal.signal(signal.SIGTERM,lambda *_:sys.exit(1))
flag = "0" if os.getenv("LAB_TRANSLATE_OFF") == "1" else "1"
original=run.node_flags
run.node_flags=lambda root, build=False:original(root,build)+(['-e','LESSON_TRANSLATE_V2='+flag] if not build else [])
try: run.main()
except (Exception,KeyboardInterrupt):
 run.report('FAIL '+run.PHASE+' (details suppressed)')
 sys.exit(1)
