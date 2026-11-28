import socket,json,sys,time
s=socket.create_connection(("127.0.0.1",4455),timeout=10); f=s.makefile('rw')
f.readline()
def cmd(c,**a):
    f.write(json.dumps({"execute":c,"arguments":a})+"\n"); f.flush()
    while True:
        r=json.loads(f.readline())
        if "return" in r or "error" in r: return r
cmd("qmp_capabilities")
print(cmd("screendump",filename=sys.argv[1],format="png"))
print(cmd("query-status"))
