import React, {useMemo, useRef, useState} from 'react';
import {
  Alert, FlatList, Modal, Pressable, SafeAreaView, ScrollView,
  StyleSheet, Text, TextInput, View, useWindowDimensions
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import * as Speech from 'expo-speech';
import {StatusBar} from 'expo-status-bar';
import {VideoView, useVideoPlayer} from 'expo-video';
import {cancel as ffCancel, execute, getMediaInformation} from 'munim-ffmpeg';

type Clip = {
  id: string; path: string; name: string; durationMs: number;
  width?: number; height?: number; fps?: number; hasAudio?: boolean;
};
type TimelineItem = {
  id: string; path: string; name: string; inMs: number;
  outMs: number; sourceDurationMs: number;
};
type AudioInfo = {path: string; name: string; durationMs: number};

const C = {
  bg:'#080d16', panel:'#101827', panel2:'#152033', border:'#26364d',
  text:'#edf4ff', muted:'#8fa1b8', accent:'#3b82f6', green:'#27c281',
  red:'#ef4444', orange:'#f59e0b', selected:'#1c477d'
};

const uid = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
const sec = (ms:number) => (Math.max(0,ms)/1000).toFixed(2);
const srtTime = (ms:number) => {
  ms=Math.max(0,Math.round(ms));
  const h=Math.floor(ms/3600000), m=Math.floor((ms%3600000)/60000), s=Math.floor((ms%60000)/1000), z=ms%1000;
  return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')},${String(z).padStart(3,'0')}`;
};
const time = (ms:number) => {
  ms=Math.max(0,Math.round(ms));
  const h=Math.floor(ms/3600000), m=Math.floor((ms%3600000)/60000), s=Math.floor((ms%60000)/1000);
  return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
};
const ffTime = (ms:number) => `${(Math.max(0,ms)/1000).toFixed(3)}`;
const safeName = (n:string) => n.replace(/[^a-zA-Z0-9._-]/g,'_');

async function copyIntoApp(uri:string, name:string) {
  const dir = `${FileSystem.documentDirectory}media/`;
  await FileSystem.makeDirectoryAsync(dir,{intermediates:true}).catch(()=>{});
  const dest = `${dir}${Date.now()}_${safeName(name)}`;
  await FileSystem.copyAsync({from:uri,to:dest});
  return dest;
}

async function pickFiles(type:string|string[], multiple=true) {
  const r = await DocumentPicker.getDocumentAsync({type,multiple,copyToCacheDirectory:true});
  if (r.canceled) return [];
  return r.assets || [];
}

async function probeDuration(path:string):Promise<{durationMs:number,width:number,height:number,fps:number}> {
  const info:any = await getMediaInformation(path);
  const fmt = info?.format || {};
  const streams = info?.streams || [];
  const v = streams.find((x:any)=>x.codec_type==='video') || {};
  const dur = Number(fmt.duration ?? v.duration ?? 0);
  let fps = 0;
  const rate = String(v.r_frame_rate || '0/1');
  const [a,b] = rate.split('/').map(Number);
  if (b) fps = a/b;
  return {durationMs:Math.round(dur*1000),width:Number(v.width||0),height:Number(v.height||0),fps};
}

function cloneItem(i:TimelineItem, trim?:{inMs:number,outMs:number}):TimelineItem {
  return {...i,id:uid(),inMs:trim?.inMs ?? i.inMs,outMs:trim?.outMs ?? i.outMs};
}

function buildCenterFill(items:TimelineItem[], target:number, custom?:Set<string>):TimelineItem[] {
  if (items.length<3) throw new Error('At least 3 timeline clips are required for automatic matching because the first and last clips are protected.');
  const first=items[0], last=items[items.length-1];
  const center=items.slice(1,-1);
  const pool=(custom ? center.filter(x=>custom.has(x.id)) : center);
  if (!pool.length) throw new Error('Select at least one center clip.');
  const base=[first,...center,last];
  let total=base.reduce((s,x)=>s+x.outMs-x.inMs,0);
  if (total>target) {
    const out=base.map(x=>({...x,id:uid()}));
    let excess=total-target;
    for(let i=out.length-2;i>=1 && excess>0;i--) {
      const len=out[i].outMs-out[i].inMs;
      const cut=Math.min(len,excess);
      out[i].outMs-=cut; excess-=cut;
      if(out[i].outMs<=out[i].inMs) out.splice(i,1);
    }
    if(excess>0) throw new Error('Target is shorter than the protected first + last clips.');
    return out;
  }
  if(total===target) return base.map(x=>({...x,id:uid()}));
  const out=base.map(x=>({...x,id:uid()}));
  let remaining=target-total;
  let cursor=0;
  while(remaining>0) {
    const source=pool[cursor%pool.length];
    const len=source.outMs-source.inMs;
    const take=Math.min(len,remaining);
    const filler=cloneItem(source,{inMs:source.inMs,outMs:source.inMs+take});
    out.splice(out.length-1,0,filler);
    remaining-=take;
    cursor++;
  }
  return out;
}

function concatPaths(paths:string[]) {
  return paths.map(p=>`file '${p.replace(/'/g,"'\\'")}'`).join('\n');
}

export default function App() {
  const {width} = useWindowDimensions();
  const [library,setLibrary]=useState<Clip[]>([]);
  const [timeline,setTimeline]=useState<TimelineItem[]>([]);
  const [selected,setSelected]=useState<number|null>(null);
  const [playhead,setPlayhead]=useState(0);
  const [audio,setAudio]=useState<AudioInfo|null>(null);
  const [audioStart,setAudioStart]=useState('0');
  const [audioEnd,setAudioEnd]=useState('0');
  const [videoVol,setVideoVol]=useState('100');
  const [addedVol,setAddedVol]=useState('100');
  const [progress,setProgress]=useState(0);
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState('Ready');
  const [matchOpen,setMatchOpen]=useState(false);
  const [customOpen,setCustomOpen]=useState(false);
  const [customIds,setCustomIds]=useState<Set<string>>(new Set());
  const [exactChoice,setExactChoice]=useState(false);
  const [text,setText]=useState('');
  const [language,setLanguage]=useState('en-US');
  const [rate,setRate]=useState('1');
  const [pitch,setPitch]=useState('1');
  const [srtPath,setSrtPath]=useState<string|null>(null);
  const [logs,setLogs]=useState('');
  const activeSession=useRef<number|undefined>(undefined);

  const total = useMemo(()=>timeline.reduce((s,x)=>s+x.outMs-x.inMs,0),[timeline]);
  const target = audio ? Math.round(audio.durationMs + Number(audioStart||0)*1000 + Number(audioEnd||0)*1000) : 0;
  const selectedItem = selected==null ? null : timeline[selected] || null;

  const playerSource = selectedItem ? {uri:selectedItem.path} : null;
  const player = useVideoPlayer(playerSource as any, p=>{p.loop=false;});

  const run = async (args:string[], weightStart:number, weightSpan:number) => {
    let local=0;
    const r=await execute(args,
      m=>setLogs(x=>(x+'\n'+m).slice(-5000)),
      (timeMs)=>{
        // FFmpeg statistics are command-local; map roughly into export progress.
        const guess=Math.min(99, Math.max(local, Math.round(weightStart+weightSpan*Math.min(1,timeMs/Math.max(1,target)))));
        local=guess; setProgress(guess);
      },
      id=>{activeSession.current=id;}
    );
    if(!r.success && !r.cancelled) throw new Error(r.failStackTrace || r.output || `FFmpeg error ${r.returnCode}`);
    return r;
  };

  async function importVideos() {
    try {
      const assets=await pickFiles(['video/mp4','video/*']);
      const newClips:Clip[]=[];
      for(const a of assets) {
        setStatus(`Importing ${a.name}...`);
        const path=await copyIntoApp(a.uri,a.name);
        const p=await probeDuration(path);
        if(!p.durationMs) throw new Error(`Could not read duration: ${a.name}`);
        const mediaInfo:any=await getMediaInformation(path);
        const hasAudio=Array.isArray(mediaInfo?.streams) && mediaInfo.streams.some((x:any)=>x.codec_type==='audio');
        newClips.push({id:uid(),path,name:a.name,durationMs:p.durationMs,width:p.width,height:p.height,fps:p.fps,hasAudio});
      }
      setLibrary(x=>[...x,...newClips]);
      setStatus(`${newClips.length} clip(s) imported`);
    } catch(e:any){Alert.alert('Import error',e.message||String(e));}
  }

  function addClip(c:Clip,index?:number) {
    const item:TimelineItem={id:uid(),path:c.path,name:c.name,inMs:0,outMs:c.durationMs,sourceDurationMs:c.durationMs};
    setTimeline(x=>{const y=[...x]; if(index==null)y.push(item); else y.splice(index,0,item); return y;});
  }

  function addSelected() {
    library.forEach((c,i)=>addClip(c));
    if(library.length)setSelected(timeline.length+library.length-1);
  }

  function removeLibrary() {
    if(!library.length)return;
    Alert.alert('Clear library?','This removes imported entries from the app library but not source files already copied into app storage.',[
      {text:'Cancel',style:'cancel'},{text:'Clear',style:'destructive',onPress:()=>setLibrary([])}
    ]);
  }

  function applyTrim() {
    if(selected==null)return;
    const it=timeline[selected];
    setTimeline(x=>x.map((v,i)=>i===selected?{...v,inMs:Math.max(0,Math.min(v.outMs-1,Number(inRef)||0)),outMs:Math.max(Number(inRef)+1,Math.min(v.sourceDurationMs,Number(outRef)||v.outMs))}:v));
  }
  const [inRef,setInRef]=useState('0');
  const [outRef,setOutRef]=useState('0');

  function selectTimeline(i:number) {
    setSelected(i);
    const it=timeline[i]; if(it){setInRef(String(it.inMs));setOutRef(String(it.outMs));}
  }

  function splitAtPlayhead() {
    if(selected==null)return;
    const it=timeline[selected];
    const local=playhead - timeline.slice(0,selected).reduce((s,x)=>s+x.outMs-x.inMs,0);
    const at=it.inMs+Math.round(local);
    if(at<=it.inMs || at>=it.outMs)return Alert.alert('Split','Move the playhead inside the selected clip.');
    const a={...it,id:uid(),outMs:at}, b={...it,id:uid(),inMs:at};
    setTimeline(x=>{const y=[...x];y.splice(selected,1,a,b);return y;});
    setSelected(selected+1);
  }

  function deleteSelected() {
    if(selected==null)return;
    setTimeline(x=>x.filter((_,i)=>i!==selected));
    setSelected(null);
  }
  function duplicateSelected() {
    if(selected==null)return;
    const copy=cloneItem(timeline[selected]);
    setTimeline(x=>{const y=[...x];y.splice(selected+1,0,copy);return y;});
    setSelected(selected+1);
  }
  function move(delta:number) {
    if(selected==null)return;
    const j=selected+delta;if(j<0||j>=timeline.length)return;
    setTimeline(x=>{const y=[...x];[y[selected],y[j]]=[y[j],y[selected]];return y;});
    setSelected(j);
  }

  async function importAudio() {
    try {
      const assets=await pickFiles(['audio/*'],false);
      if(!assets[0])return;
      const a=assets[0],path=await copyIntoApp(a.uri,a.name);
      let duration=0;
      try {duration=(await probeDuration(path)).durationMs;} catch {}
      const info={path,name:a.name,durationMs:duration};
      setAudio(info);
      setStatus(`Audio attached: ${a.name}`);
      if(duration) setTimeout(()=>setMatchOpen(true),200);
    }catch(e:any){Alert.alert('Audio error',e.message||String(e));}
  }

  function applyTiming() {
    const st=Math.max(0,Number(audioStart)||0), en=Math.max(0,Number(audioEnd)||0);
    setAudioStart(String(st));setAudioEnd(String(en));
    if(audio)setMatchOpen(true);
  }

  function openMatch() {
    if(!audio)return Alert.alert('Audio','Attach narration audio first.');
    setMatchOpen(true);
  }

  function doMatch(all:boolean) {
    if(!audio)return;
    try {
      const ids=all?undefined:customIds;
      const matched=buildCenterFill(timeline,target,ids);
      setTimeline(matched);
      setSelected(Math.min(selected??0,matched.length-1));
      setMatchOpen(false);setCustomOpen(false);
      setStatus(`Timeline matched to ${time(target)}`);
    }catch(e:any){Alert.alert('Cannot match',e.message||String(e));}
  }

  function toggleCustom(id:string) {
    setCustomIds(s=>{const n=new Set(s);n.has(id)?n.delete(id):n.add(id);return n;});
  }

  async function exportVideo(exact:boolean) {
    if(!timeline.length)return Alert.alert('Export','Timeline is empty.');
    if(!audio)return Alert.alert('Export','Attach audio before export.');
    if(total!==target)return setMatchOpen(true);
    try {
      setBusy(true); setProgress(0); setLogs(''); setExactChoice(exact);
      const dir=`${FileSystem.documentDirectory}exports/`;
      await FileSystem.makeDirectoryAsync(dir,{intermediates:true}).catch(()=>{});
      const work=`${dir}job_${Date.now()}/`;
      await FileSystem.makeDirectoryAsync(work,{intermediates:true});
      const out=`${dir}ClipMuxer_${Date.now()}.mp4`;
      const startMs=Math.max(0,Number(audioStart)||0)*1000;
      const endMs=Math.max(0,Number(audioEnd)||0)*1000;
      const ov=Math.max(0,Number(videoVol)||0)/100;
      const av=Math.max(0,Number(addedVol)||0)/100;

      // Fast mode can only stream-copy a homogeneous video timeline. If source
      // dimensions differ, automatically use the exact encoder so concat cannot fail.
      const first=timeline[0];
      const firstClip=library.find(c=>c.path===first.path);
      const homogeneous=timeline.every(it=>{
        const c=library.find(x=>x.path===it.path);
        return !c || (c.width===firstClip?.width && c.height===firstClip?.height);
      });
      const useExact=exact || !homogeneous;
      if(!exact && !homogeneous) setStatus('Source formats differ; using compatible exact encoding.');

      const videoSegs:string[]=[];
      const audioSegs:string[]=[];
      const sourceHasAudio=timeline.every(it=>library.find(c=>c.path===it.path)?.hasAudio===true);
      const perClip=Math.max(1,Math.floor(30/timeline.length));
      let firstW=firstClip?.width || 1280, firstH=firstClip?.height || 720;

      for(let i=0;i<timeline.length;i++) {
        const it=timeline[i];
        const dur=Math.max(1,it.outMs-it.inMs);
        const vseg=`${work}v_${i}.mp4`;
        const aseg=`${work}a_${i}.m4a`;
        if(useExact) {
          await run(['-y','-ss',ffTime(it.inMs),'-i',it.path,'-t',ffTime(dur),
            '-vf',`scale=${firstW}:${firstH}:force_original_aspect_ratio=decrease,pad=${firstW}:${firstH}:(ow-iw)/2:(oh-ih)/2,format=yuv420p`,
            '-r','30','-c:v','libx264','-preset','veryfast','-crf','20','-an',vseg],
            Math.round(30*i/timeline.length),perClip);
        } else if(it.inMs===0 && it.outMs>=it.sourceDurationMs-5) {
          videoSegs.push(it.path);
        } else {
          await run(['-y','-ss',ffTime(it.inMs),'-i',it.path,'-t',ffTime(dur),'-an','-c:v','copy','-avoid_negative_ts','make_zero',vseg],
            Math.round(30*i/timeline.length),perClip);
        }
        if(useExact || !(it.inMs===0 && it.outMs>=it.sourceDurationMs-5)) videoSegs.push(vseg);

        if(sourceHasAudio) {
          await run(['-y','-ss',ffTime(it.inMs),'-i',it.path,'-t',ffTime(dur),'-vn','-c:a','aac','-b:a','192k',aseg],
            30+Math.round(15*i/timeline.length),Math.max(1,Math.floor(15/timeline.length)));
          audioSegs.push(aseg);
        }
      }

      const videoList=`${work}video.txt`;
      await FileSystem.writeAsStringAsync(videoList,concatPaths(videoSegs));
      const videoTimeline=`${work}video_timeline.mp4`;
      await run(['-y','-f','concat','-safe','0','-i',videoList,'-map','0:v:0','-an','-c:v','copy','-fflags','+genpts','-avoid_negative_ts','make_zero','-movflags','+faststart',videoTimeline],45,20);

      const inputs=['-y','-i',videoTimeline];
      let filter:string;
      if(sourceHasAudio) {
        const audioList=`${work}audio.txt`;
        await FileSystem.writeAsStringAsync(audioList,concatPaths(audioSegs));
        inputs.push('-f','concat','-safe','0','-i',audioList,'-i',audio.path);
        filter=`[1:a]volume=${ov}[orig];[2:a]adelay=${Math.round(startMs)}:all=1,volume=${av},apad=pad_dur=${endMs/1000}[added];[orig][added]amix=inputs=2:duration=longest:dropout_transition=0[aout]`;
      } else {
        inputs.push('-i',audio.path);
        filter=`[1:a]adelay=${Math.round(startMs)}:all=1,volume=${av},apad=pad_dur=${endMs/1000}[aout]`;
      }
      const audioMap=sourceHasAudio?'[aout]':'[aout]';
      await run([...inputs,'-filter_complex',filter,'-map','0:v:0','-map',audioMap,
        '-c:v','copy','-c:a','aac','-b:a','192k','-t',ffTime(target),'-movflags','+faststart',out],65,35);

      setProgress(100); setStatus(`Exported: ${out.split('/').pop()}`);
      if(await Sharing.isAvailableAsync()) await Sharing.shareAsync(out,{mimeType:'video/mp4'});
      Alert.alert('Export complete',`Saved ${out.split('/').pop()}`);
    } catch(e:any) {
      Alert.alert('Export failed',e.message||String(e)); setStatus('Export failed');
    } finally { setBusy(false); activeSession.current=undefined; }
  }

  async function saveProject() {
    try {
      const p=`${FileSystem.documentDirectory}ClipMuxer_${Date.now()}.json`;
      const data={version:'mobile-1.0',timeline,library,audio,audioStart,audioEnd,videoVol,addedVol,srtPath,tts:{text,language,rate,pitch}};
      await FileSystem.writeAsStringAsync(p,JSON.stringify(data,null,2));
      if(await Sharing.isAvailableAsync())await Sharing.shareAsync(p,{mimeType:'application/json'});
    }catch(e:any){Alert.alert('Save project',e.message||String(e));}
  }

  async function createSrt() {
    if(!text.trim())return Alert.alert('SRT','Enter narration text first.');
    const dir=FileSystem.documentDirectory||FileSystem.cacheDirectory!;
    const p=`${dir}narration_${Date.now()}.srt`;
    const words=text.trim().split(/\s+/);
    const cps=Math.max(1,13*Number(rate||1));
    const totalMs=Math.max(1000,Math.round(words.join(' ').length/cps*1000));
    const each=totalMs/Math.max(1,words.length);
    let out='';
    words.forEach((w,i)=>{
      const a=Math.round(i*each),b=Math.round((i+1)*each);
      out+=`${i+1}\n${srtTime(a)} --> ${srtTime(b)}\n${w}\n\n`;
    });
    await FileSystem.writeAsStringAsync(p,out);
    setSrtPath(p);
    if(await Sharing.isAvailableAsync())await Sharing.shareAsync(p,{mimeType:'application/x-subrip'});
  }

  function previewTts() {
    Speech.stop();
    Speech.speak(text,{language,rate:Math.max(.1,Math.min(2,Number(rate)||1)),pitch:Math.max(.5,Math.min(2,Number(pitch)||1))});
  }

  const renderLibrary=({item,index}:{item:Clip,index:number})=>(
    <Pressable style={styles.listRow} onPress={()=>addClip(item)}>
      <View style={{flex:1}}>
        <Text numberOfLines={1} style={styles.rowTitle}>{item.name}</Text>
        <Text style={styles.rowMeta}>{time(item.durationMs)} · {item.width}×{item.height}</Text>
      </View>
      <Text style={styles.plus}>＋</Text>
    </Pressable>
  );

  return <SafeAreaView style={styles.root}>
    <StatusBar style="light"/>
    <ScrollView contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <View><Text style={styles.brand}>ClipMuxer</Text><Text style={styles.subtitle}>Professional Audio Match · Android</Text></View>
        <Pressable style={styles.headerBtn} onPress={saveProject}><Text style={styles.btnText}>Save Project</Text></Pressable>
      </View>

      <View style={styles.preview}>
        {selectedItem ? <VideoView style={{width:width-32,height:Math.min(width*.56,260)}} player={player} nativeControls contentFit="contain"/> :
          <View style={styles.emptyPreview}><Text style={styles.emptyBig}>VIDEO PREVIEW</Text><Text style={styles.muted}>Import a clip and tap it to preview</Text></View>}
      </View>

      <Section title="CLIP LIBRARY">
        <View style={styles.buttonGrid}>
          <Button title="+ Clips" onPress={importVideos}/>
          <Button title="Add All" onPress={addSelected}/>
          <Button title="Clear Library" onPress={removeLibrary}/>
        </View>
        <FlatList data={library} renderItem={renderLibrary} keyExtractor={x=>x.id} scrollEnabled={false}/>
      </Section>

      <Section title={`TIMELINE · ${time(total)}`}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.timeline}>
          {timeline.map((it,i)=><Pressable key={it.id} onPress={()=>selectTimeline(i)}
            style={[styles.clipBox,i===selected&&styles.clipSelected,{width:Math.max(110,Math.min(220,(it.outMs-it.inMs)/100))}]}>
            <Text numberOfLines={1} style={styles.clipName}>{i+1}. {it.name}</Text>
            <Text style={styles.clipTime}>{time(it.outMs-it.inMs)}</Text>
          </Pressable>)}
          {!timeline.length&&<Text style={styles.muted}>Add clips from the library.</Text>}
        </ScrollView>
        <View style={styles.toolRow}>
          <Button title="◀" onPress={()=>move(-1)} small/><Button title="▶" onPress={()=>move(1)} small/>
          <Button title="Duplicate" onPress={duplicateSelected} small/><Button title="Split" onPress={splitAtPlayhead} small/>
          <Button title="Delete" onPress={deleteSelected} small danger/>
        </View>
        <Text style={styles.label}>Playhead (ms)</Text>
        <TextInput keyboardType="numeric" style={styles.input} value={String(Math.round(playhead))} onChangeText={x=>setPlayhead(Number(x)||0)}/>
        {selectedItem&&<View style={styles.trimBox}>
          <Text style={styles.label}>Selected clip: {selectedItem.name}</Text>
          <View style={styles.two}><Field label="In ms" value={inRef} onChange={setInRef}/><Field label="Out ms" value={outRef} onChange={setOutRef}/></View>
          <Button title="Trim Selected" onPress={applyTrim}/>
        </View>}
      </Section>

      <Section title="AUDIO & NARRATION">
        <Button title={audio?`Audio: ${audio.name}`:'Import Audio'} onPress={importAudio}/>
        {audio&&<Text style={styles.rowMeta}>Duration {time(audio.durationMs)} · Target {time(target)}</Text>}
        <View style={styles.two}><Field label="Start (sec)" value={audioStart} onChange={setAudioStart}/><Field label="End (sec)" value={audioEnd} onChange={setAudioEnd}/></View>
        <Button title="Apply Timing / Match" onPress={applyTiming}/>
        <View style={styles.two}><Field label="Video sound %" value={videoVol} onChange={setVideoVol}/><Field label="Added voice %" value={addedVol} onChange={setAddedVol}/></View>
      </Section>

      <Section title="TEXT / TTS">
        <TextInput style={[styles.input,styles.textArea]} multiline placeholder="Enter narration text..." placeholderTextColor={C.muted} value={text} onChangeText={setText}/>
        <View style={styles.two}><Field label="Language" value={language} onChange={setLanguage}/><Field label="Speed" value={rate} onChange={setRate}/></View>
        <Field label="Pitch" value={pitch} onChange={setPitch}/>
        <View style={styles.buttonGrid}><Button title="▶ Android TTS Preview" onPress={previewTts}/><Button title="Create SRT" onPress={createSrt}/></View>
        <Text style={styles.note}>The desktop build uses Edge TTS. Android system TTS is used here for offline preview; imported/generated audio is still the export source.</Text>
      </Section>

      <Section title="EXPORT">
        <View style={styles.exportButtons}>
          <Button title="⚡ ULTRA-FAST" onPress={()=>exportVideo(false)} disabled={busy}/>
          <Button title="EXACT" onPress={()=>exportVideo(true)} disabled={busy}/>
        </View>
        <Button title="Match Timeline to Audio" onPress={openMatch}/>
        {busy&&<View style={styles.progress}><Text style={styles.progressText}>{progress}% · {status}</Text><View style={styles.bar}><View style={[styles.barFill,{width:`${progress}%`}]}/></View><Button title="Cancel Export" onPress={()=>{if(activeSession.current)ffCancel(activeSession.current)}} danger/></View>}
        <Text style={styles.status}>{status}</Text>
      </Section>

      <Text style={styles.footer}>ClipMuxer Mobile V1 · Local processing with native FFmpeg</Text>
    </ScrollView>

    <Modal visible={matchOpen} transparent animationType="slide" onRequestClose={()=>setMatchOpen(false)}>
      <View style={styles.modalShade}><View style={styles.modal}>
        <Text style={styles.modalTitle}>Match Clips to Audio</Text>
        <Text style={styles.muted}>Current: {time(total)} · Target: {time(target)}</Text>
        <Button title="Duplicate All Center Clips" onPress={()=>doMatch(true)}/>
        <Button title="Choose Custom Center Clips" onPress={()=>{setMatchOpen(false);setCustomOpen(true)}}/>
        <Button title="Not Now" onPress={()=>setMatchOpen(false)}/>
      </View></View>
    </Modal>

    <Modal visible={customOpen} transparent animationType="slide" onRequestClose={()=>setCustomOpen(false)}>
      <View style={styles.modalShade}><View style={styles.modal}>
        <Text style={styles.modalTitle}>Choose Repeat Pool</Text>
        {timeline.slice(1,-1).map((it)=><Pressable key={it.id} style={styles.checkRow} onPress={()=>toggleCustom(it.id)}>
          <View style={[styles.check,customIds.has(it.id)&&styles.checked]}><Text>{customIds.has(it.id)?'✓':''}</Text></View>
          <Text style={styles.rowTitle}>{it.name} · {time(it.outMs-it.inMs)}</Text>
        </Pressable>)}
        <Button title="Apply Custom Match" onPress={()=>doMatch(false)}/>
        <Button title="Cancel" onPress={()=>setCustomOpen(false)}/>
      </View></View>
    </Modal>
  </SafeAreaView>;
}

function Section({title,children}:{title:string,children:React.ReactNode}) {
  return <View style={styles.section}><Text style={styles.sectionTitle}>{title}</Text>{children}</View>
}
function Button({title,onPress,small=false,danger=false,disabled=false}:{title:string,onPress:()=>void,small?:boolean,danger?:boolean,disabled?:boolean}) {
  return <Pressable disabled={disabled} onPress={onPress} style={[styles.button,small&&styles.smallButton,danger&&styles.dangerButton,disabled&&{opacity:.45}]}>
    <Text style={styles.buttonText}>{title}</Text>
  </Pressable>
}
function Field({label,value,onChange}:{label:string,value:string,onChange:(x:string)=>void}) {
  return <View style={{flex:1,marginBottom:8}}><Text style={styles.label}>{label}</Text><TextInput value={value} onChangeText={onChange} style={styles.input} placeholderTextColor={C.muted}/></View>
}

const styles=StyleSheet.create({
  root:{flex:1,backgroundColor:C.bg},
  content:{padding:16,paddingBottom:50},
  header:{flexDirection:'row',justifyContent:'space-between',alignItems:'center',marginBottom:14},
  brand:{fontSize:27,fontWeight:'800',color:C.text},subtitle:{color:C.muted,fontSize:12},
  headerBtn:{backgroundColor:C.panel2,borderColor:C.border,borderWidth:1,paddingHorizontal:12,paddingVertical:9,borderRadius:10},
  btnText:{color:C.text,fontWeight:'700'},
  preview:{backgroundColor:'#03060a',borderRadius:14,borderWidth:1,borderColor:C.border,overflow:'hidden',marginBottom:14,minHeight:180,justifyContent:'center'},
  emptyPreview:{height:200,alignItems:'center',justifyContent:'center'},emptyBig:{color:C.muted,fontWeight:'800',letterSpacing:1},
  section:{backgroundColor:C.panel,borderRadius:14,borderWidth:1,borderColor:C.border,padding:13,marginBottom:13},
  sectionTitle:{color:C.text,fontWeight:'800',fontSize:13,letterSpacing:.8,marginBottom:10},
  buttonGrid:{flexDirection:'row',gap:8,flexWrap:'wrap'},
  button:{backgroundColor:C.accent,paddingHorizontal:13,paddingVertical:10,borderRadius:10,marginBottom:8,alignItems:'center'},
  smallButton:{paddingHorizontal:11,paddingVertical:8},dangerButton:{backgroundColor:'#7f1d1d'},buttonText:{color:'#fff',fontWeight:'800',fontSize:12},
  listRow:{flexDirection:'row',alignItems:'center',paddingVertical:10,borderBottomWidth:1,borderBottomColor:C.border},
  rowTitle:{color:C.text,fontWeight:'700',fontSize:13},rowMeta:{color:C.muted,fontSize:11,marginTop:3},plus:{color:C.accent,fontSize:25},
  muted:{color:C.muted,fontSize:12},timeline:{paddingVertical:8,gap:8,minWidth:'100%'},
  clipBox:{backgroundColor:C.panel2,borderColor:C.border,borderWidth:1,borderRadius:10,padding:10,height:68,justifyContent:'space-between'},
  clipSelected:{backgroundColor:C.selected,borderColor:C.accent,borderWidth:2},clipName:{color:C.text,fontWeight:'800',fontSize:11},clipTime:{color:C.muted,fontSize:10},
  toolRow:{flexDirection:'row',gap:6,flexWrap:'wrap'},label:{color:C.muted,fontSize:10,marginBottom:4},input:{backgroundColor:'#0b1320',borderColor:C.border,borderWidth:1,borderRadius:9,color:C.text,paddingHorizontal:10,paddingVertical:9,marginBottom:8},
  textArea:{minHeight:100,textAlignVertical:'top'},two:{flexDirection:'row',gap:8},trimBox:{marginTop:6,borderTopWidth:1,borderTopColor:C.border,paddingTop:10},
  exportButtons:{flexDirection:'row',gap:8},progress:{marginTop:8},progressText:{color:C.text,fontWeight:'700',marginBottom:7},bar:{height:10,backgroundColor:'#0b1320',borderRadius:8,overflow:'hidden',marginBottom:9},barFill:{height:'100%',backgroundColor:C.green},
  status:{color:C.muted,fontSize:11,marginTop:5},note:{color:C.muted,fontSize:11,lineHeight:17},footer:{color:'#52647b',fontSize:10,textAlign:'center',marginTop:6},
  modalShade:{flex:1,backgroundColor:'rgba(0,0,0,.72)',justifyContent:'flex-end'},modal:{backgroundColor:C.panel,padding:18,borderTopLeftRadius:20,borderTopRightRadius:20,borderColor:C.border,borderWidth:1,maxHeight:'80%'},
  modalTitle:{fontSize:20,fontWeight:'800',color:C.text,marginBottom:5},checkRow:{flexDirection:'row',alignItems:'center',paddingVertical:10,borderBottomWidth:1,borderBottomColor:C.border,gap:10},check:{width:24,height:24,borderRadius:6,borderWidth:1,borderColor:C.border,alignItems:'center',justifyContent:'center'},checked:{backgroundColor:C.accent,borderColor:C.accent}
});
