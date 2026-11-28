import sys
src,dst,start,mb=sys.argv[1],sys.argv[2],int(sys.argv[3]),int(sys.argv[4])
f=open(src,'rb'); f.seek(start*512); o=open(dst,'wb')
rem=mb*2**20
while rem>0:
    d=f.read(min(rem,16*2**20)); 
    if not d: break
    o.write(d); rem-=len(d)
