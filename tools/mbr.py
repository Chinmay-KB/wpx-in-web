import struct,sys
f=open(sys.argv[1],'rb'); m=f.read(512)
for i in range(4):
    e=m[446+16*i:462+16*i]
    t=e[4]; st,ln=struct.unpack('<II',e[8:16])
    if t:
        f.seek(st*512); b=f.read(512)
        print(i,"type",hex(t),"boot",hex(e[0]),"start",st,"MB",ln*512//2**20,"oem",b[3:11])
