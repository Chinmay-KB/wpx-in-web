import struct,sys
src,dst=sys.argv[1],sys.argv[2]
f=open(src,'rb'); f.seek(0,2); end=f.tell()
f.seek(end-512); ft=f.read(512)
assert ft[:8]==b'conectix'
vsize,=struct.unpack('>Q',ft[48:56]); doff,=struct.unpack('>Q',ft[16:24])
f.seek(doff); h=f.read(1024)
assert h[:8]==b'cxsparse'
toff,=struct.unpack('>Q',h[16:24]); n,bs=struct.unpack('>II',h[28:36])
f.seek(toff); bat=struct.unpack('>%dI'%n,f.read(4*n))
bm=((bs//512+7)//8+511)//512*512
o=open(dst,'wb'); o.truncate(vsize)
cnt=0
for i,e in enumerate(bat):
    if e==0xFFFFFFFF: continue
    f.seek(e*512+bm); d=f.read(bs); o.seek(i*bs); o.write(d); cnt+=1
o.close(); print("blocks",cnt,"vsize",vsize)
