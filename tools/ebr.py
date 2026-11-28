import struct,sys
f=open(sys.argv[1],'rb'); base=88065; cur=base; k=0
while True:
    f.seek(cur*512); m=f.read(512)
    if m[510:512]!=b'\x55\xaa': print("bad ebr at",cur); break
    e=m[446:462]; t=e[4]; st,ln=struct.unpack('<II',e[8:16]); s=cur+st
    f.seek(s*512); b=f.read(512)
    print("logical",k,"type",hex(t),"start",s,"MB",ln*512//2**20,"oem",b[3:11])
    n=m[462:478]
    if n[4]==0: break
    nst,=struct.unpack('<I',n[8:12]); cur=base+nst; k+=1
