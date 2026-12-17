"""Maintain message relationships without retaining customer text on disk."""
import os
import sqlite3
import time
from contextlib import closing
from pathlib import Path
from aiogram.types import MessageEntity


def group(owner, mid, parts=None):
    if not mid or not os.environ.get("BOT_STATE_DIR"):
        return [mid] if mid else []
    path=Path(os.environ["BOT_STATE_DIR"])/"parts.db"
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS parts(owner INTEGER,mid INTEGER,root INTEGER,idx INTEGER,at INTEGER,PRIMARY KEY(owner,mid))")
        db.execute("CREATE INDEX IF NOT EXISTS by_root ON parts(owner,root)")
        row=db.execute("SELECT root FROM parts WHERE owner=? AND mid=?",(owner,mid)).fetchone()
        root=row[0] if row else mid
        if parts is None:
            return [r[0] for r in db.execute("SELECT mid FROM parts WHERE owner=? AND root=? ORDER BY idx",(owner,root))] or [mid]
        db.execute("DELETE FROM parts WHERE (owner=? AND root=?) OR at<?",(owner,root,int(time.time())-365*86400))
        if len(parts)>1:
            db.executemany("INSERT OR REPLACE INTO parts VALUES(?,?,?,?,?)",
                           [(owner,m,parts[0],i,int(time.time())) for i,m in enumerate(parts)])


def split_message(text):
    spans=getattr(text,"spans",[])
    pieces=[]
    start=0
    while start<len(text):
        end=min(start+1950,len(text))
        if end<len(text):
            line=text.rfind("\n",start+1000,end)
            if line>=0:
                end=line+1
        pieces.append((start,end))
        start=end
    def size(value):
        return len(value.encode("utf-16-le"))//2
    for i,(start,end) in enumerate(pieces):
        prefix=f"{getattr(text,'reference','Продолжение')} · {i+1}/{len(pieces)}\n" if len(pieces)>1 else ""
        entities=[]
        for a,b,url in spans:
            if b<=start or a>=end or (url and (a<start or b>end)):
                continue
            entities.append(MessageEntity(type="text_link" if url else "blockquote",url=url,
                offset=size(prefix+text[start:max(a,start)]),length=size(text[max(a,start):min(b,end)])))
        yield prefix+text[start:end],entities
