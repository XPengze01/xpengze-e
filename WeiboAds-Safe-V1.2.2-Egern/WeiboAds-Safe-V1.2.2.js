/**
 * Weibo Ads Safe V1.2.9 — native Egern response filter.
 * Based on online V1.2.3 and user-supplied V1.2.4. References: fmz200, zmqcherish, RuCu6, ddgksf2013.
 * Explicit ad evidence; protect followed author post subtrees on home timelines.
 * Unknown generic containers, account/publication endpoints, malformed/error responses pass through.
 * Search, hot search and discovery: targeted markers from fmz200's weibo_ads.js
 * and ddgksf2013's weibo_json.js. Preserve unmarked results and topic rankings.
 * Profile timelines filter marked ad entries in feed lists, following the route
 * evidence from zmqcherish and yichahucha. Preserve normal posts and profile metadata.
 * Target narrow read-only endpoints for video reminders, photo ads and home tabs.
 * Video overlays and story segments require explicit ad markers.
 * Guard binary bodies and preserve non-ad parts of mixed comment feeds.
 * No recursive blanket cleanup of user objects, normal detail recommendations or search hints.
 */
const WEB_API_HOSTS=new Set(["api.weibo.cn","api.weibo.com","mapi.weibo.cn","mapi.weibo.com"]);
const LIST_KEYS=new Set(["items","statuses","datas","cards","card_group","comments","comments_list","comment_list","commentList","list","resultList","feeds","feed","sections","contents","mblog_list","status_list","head_cards","top_cards","header_cards","channels","groups","reposts","hot_reposts","data"]);
const NEST_KEYS=new Set(["data","result","payload","status","mblog","card","pageHeader","detailInfo","item","container","feed","comment","timeline","main","head","body","tab","content","dataInfo","channelInfo","header","insert_data"]);
const EXPLICIT_AD_TYPES=new Set(["ad","ads","advertisement","commercial","sponsored","sponsor","feed_ad","native_ad","ad_card","promoted_ad","promoted_post"]);
const STRONG_FEED_MODES=new Set(["feed","discovery","search","video"]);
const PROFILE_FEED_LIST_KEYS = ['items','statuses','cards','card_group','data'];
const PROFILE_FEED_LISTS = new Set(PROFILE_FEED_LIST_KEYS);
const AD_FLAGS = ['is_ad','is_ads','isAd','isAds','isAliMaMaAD'];
const AD_TYPE_KEYS = ['category','model_type','card_type','cardType','bizType','ad_type'];
const PROMOTION_FLAGS = ['is_ad','is_ads','isAd','isAds'];
const PROMOTION_TYPE_KEYS = ['type','ad_type','promotion_type'];
const AD_LIST_KEYS = ['ad','ads','ad_list','ads_list','advertises','advertisements','feed_ad_arr'];
const AD_LIST_MODES = new Set(['feed','discovery','search','video','profile','detail','comments']);
const CARD_GROUP_METADATA = new Set(['id','idstr','itemid','itemId','card_type','cardType',
  'category','model_type','display_type','type',...AD_FLAGS]);
const AD_POSITION = /(?:^|[&_|:;,?\s])is_ad_pos(?:$|[&_|:;,?=\s])/i;
const AD_LABEL = /^(?:广告|商业广告|广告微博|推广广告|广告推荐|品牌广告)$/u;
const BINARY_CONTENT_TYPE = /^(?:(?:image|audio|video)\/[^;,\s]+|application\/(?:octet-stream|pdf|(?:x-)?protobuf|zip))$/i;
const PROFILE_FEED_WRAPPERS = new Set(['data','result','payload','card']);
const HOME_TIMELINE_PATH=/^\/2\/(?:statuses\/(?:friends\/(?:timeline|mix_timeline)|friends_timeline|unread_friends(?:_timeline|\/timeline)|unread_hot_timeline|container_timeline(?:_hot|_unread)?)|groups\/timeline)\/?$/;
const GENERIC=/^\/2\/(?:cardlist|container\/get_item|page|flowpage)\/?$/;
const PROTECTED_PATH=/\/(?:statuses\/(?:update|upload|send|create|edit|destroy|share|repost|comment|publish)|(?:compose|composer|publisher|publish|draft|drafts|upload|uploads|media\/upload|photo\/upload|login|logout|account|oauth|payment|pay|order|verify|verification))(?:\/|$)/i;
const ROUTES=[["feed",/^\/(?:statuses\/(?:friends\/(?:timeline|mix_timeline)|friends_timeline|unread_friends(?:_timeline|\/timeline)|unread_hot_timeline|container_timeline(?:_hot|_unread|_topic|_topicpage)?|repost_timeline)|guest\/container_timeline_hot|groups\/timeline)\/?$/],
["comments",/^\/(?:comments\/(?:mix_comments|build_comments|hotflow)|statuses\/(?:container_detail_comment|container_detail_mix|container_detail_forward))\/?$/],
["detail",/^\/statuses\/(?:container_detail|extend|show)\/?$/],
["discovery",/^\/search\/(?:finder|container_timeline|container_discover)\/?$/],
["search",/^\/searchall\/?$/],
["video",/^\/(?:video\/(?:flow_stream|flow_stream_cache|tiny_stream_video_list|community_tab|full_screen_stream)|statuses\/video_mixtimeline)\/?$/],
["videoReminder",/^\/video\/remind_info\/?$/],
["videoPanels",/^\/(?:video\/tiny_stream_mid_detail|stories\/video_stream)\/?$/],
["photo",/^\/photo\/info\/?$/],
["homeTabs",/^\/groups\/allgroups\/v2\/?$/],
["profile",/^\/profile\/me\/?$/],
["profileFeed",/^\/profile\/(?:container_timeline|statuses(?:\/tab)?)\/?$/],
["messages",/^\/messageflow(?:\/notice)?\/?$/]];
const DEBUG=false;

function obj(v){return v!==null&&typeof v==='object'&&!Array.isArray(v);}

function flagged(v){return v===true||v===1||v==='1'||v==='true';}

function adType(v){return typeof v==='string'&&EXPLICIT_AD_TYPES.has(v.trim().toLowerCase());}

function adLabel(v){return typeof v==='string'&&AD_LABEL.test(v.trim());}

function matchesMarker(value,pattern){return typeof value==='string'&&pattern.test(value);}

function validMarker(v,depth=0){
  if(depth>3||v==null||v===false)return false;
  if(typeof v==='boolean')return v;
  if(typeof v==='number')return Number.isFinite(v)&&v>0;
  if(typeof v==='string')return !/^(?:|0|false|null|undefined)$/i.test(v.trim());
  if(Array.isArray(v))return v.some(x=>validMarker(x,depth+1));
  return obj(v)&&Object.values(v).some(x=>validMarker(x,depth+1));
}

function adId(v){return (typeof v==='string'||typeof v==='number')&&validMarker(v);}

function hasAdPromotion(v){
  if(flagged(v))return true;
  if(!obj(v))return false;
  return PROMOTION_FLAGS.some(key=>flagged(v[key]))||
    PROMOTION_TYPE_KEYS.some(key=>adType(v[key]))||
    adId(v.adid)||adId(v.ad_id)||
    (Array.isArray(v.monitor_url)&&v.monitor_url.some(x=>typeof x==='string'&&/^https?:\/\//i.test(x)))||
    adLabel(v.mark)||adLabel(v.display_text);
}

function adCandidates(item){
  if(!obj(item))return [];
  return [item,item.data,item.status,item.mblog,item.card,item.data?.mblog,item.data?.status,item.data?.card,item.card?.mblog,item.card?.data,item.card?.data?.mblog,item.card?.data?.status].filter(obj);
}

function looksLikePost(x){
  return obj(x)&&(typeof x.text==='string'||typeof x.text_raw==='string'||x.mid!=null||x.mblogtype!=null||
    (obj(x.user)&&(x.id!=null||x.idstr!=null||x.created_at!=null)));
}

function actualPost(item){
  if(!obj(item))return null;
  // Named post wrappers take priority over unrelated card users.
  for(const x of [item.mblog,item.status,item.data?.mblog,item.data?.status,item.card?.mblog,item.card?.data?.mblog,item.card?.data?.status])
    if(obj(x))return x;
  for(const x of [item,item.data,item.card?.data,item.card])if(looksLikePost(x))return x;
  return null;
}

function isFollowedAuthorPost(item){const post=actualPost(item);return !!(post&&obj(post.user)&&flagged(post.user.following));}

function isCardContainer(item){
  return obj(item)&&(Array.isArray(item.card_group)||Array.isArray(item.data?.card_group)||
    Array.isArray(item.card?.card_group)||Array.isArray(item.card?.data?.card_group));
}

function onlyCardGroup(item,depth=0){
  // An empty advertising shell can be dropped only if it has no other content.
  if(!obj(item)||depth>2)return null;
  let group=null;
  for(const key of Object.keys(item)){
    if(CARD_GROUP_METADATA.has(key))continue;
    if(group)return null;
    if(key==='card_group'&&Array.isArray(item.card_group)&&item.card_group.length){
      group=item;
    }else if(key==='card'||key==='data'){
      group=onlyCardGroup(item[key],depth+1);
      if(!group)return null;
    }else return null;
  }
  return group;
}

const SEARCH_AD_SOURCE = /(?:^|[&_|;,?\s])res_from:ads(?:$|[&_|;,?\s])/i;
const HOT_AD_POSITION = /(?:^|[&_|;,?\s])(?:ads_word|c_type:51|t:51)(?:$|[&_|;,?\s:=])/i;

function isClearlyAd(item,mode){
  if(mode==='profileFeed'){
    const post=actualPost(item);
    if(post&&(post.mblogtype===1||post.mblogtype==='1'))return true;
  }
  const feedLike=STRONG_FEED_MODES.has(mode);
  for(const d of adCandidates(item)){
    if(feedLike&&(d.mblogtype===1||d.mblogtype==='1'||d.mblogtypename==='热推'))return true;
    if(AD_FLAGS.some(key=>flagged(d[key])))return true;
    if(flagged(d.ad_state))return true;
    if(d.page_info?.actionlog?.source==='ad')return true;
    if(mode==='search'||mode==='discovery'){
      if(matchesMarker(d.itemid,SEARCH_AD_SOURCE)||matchesMarker(d.itemId,SEARCH_AD_SOURCE)||
        matchesMarker(d.actionlog?.ext,SEARCH_AD_SOURCE))return true;
      // Known horizontal image and video ad cards in search/discovery.
      if(d.card_type===118||d.card_type==='118'||d.card_type===247||d.card_type==='247')return true;
    }
    if(adLabel(d.mblogtypename)||adLabel(d.adType)||adLabel(d.commentAdType)||
      adLabel(d.content_auth_info?.content_auth_title))return true;
    if(AD_TYPE_KEYS.some(key=>adType(d[key])))return true;
    if(hasAdPromotion(d.promotion)||hasAdPromotion(d.promotion_info))return true;
    if(obj(d.ads_material_info)&&(flagged(d.ads_material_info.is_ads)||flagged(d.ads_material_info.is_ad)))return true;
    if(matchesMarker(d.itemid,AD_POSITION)||matchesMarker(d.itemId,AD_POSITION))return true;
  }
  return false;
}

function queryPairs(query){
  try{return query.split('&').filter(Boolean).map(s=>{const i=s.indexOf('=');return [decodeURIComponent(i<0?s:s.slice(0,i)).toLowerCase(),decodeURIComponent(i<0?'':s.slice(i+1)).replace(/\+/g,' ')];});}
  catch(_){return null;}
}

function genericRoute(path,query){
  const pairs=queryPairs(query);
  if(!pairs)return null;
  if(pairs.some(([key,value])=>/^(?:uid|user_id|profile_uid|target_uid)$/.test(key)&&
    value.trim()!==''&&value.trim()!=='0'))return null;
  const ids=pairs.filter(([key])=>/^(?:containerid|container_id|page_id)$/.test(key)).map(([,value])=>value);
  if(ids.length&&ids.every(value=>/^(?:100103(?:type=|$)|106003(?:type=|$))/.test(value))){
    return {type:'search',path};
  }
  // Without a known search container, only inspect identifiable hot-search cards.
  if(/^\/2\/(?:page|flowpage)\/?$/.test(path))return {type:'hotOnly',path};
  return null;
}

function readRoute(rawUrl){
  const m=/^https?:\/\/([a-z0-9.-]+)(?::(?:443|80))?(\/[^?#]*)(?:\?([^#]*))?(?:#.*)?$/i.exec(rawUrl);
  if(!m)return null;
  const host=m[1].toLowerCase(),path=m[2],query=m[3]||'';
  if(PROTECTED_PATH.test(path))return null;
  if((host==='bootpreload.uve.weibo.com'||host==='boot.biz.weibo.com')&&/^\/v\d+\/ad\/preload\/?$/.test(path))return {type:'splash',path};
  if((host==='bootrealtime.uve.weibo.com'||host==='boot.biz.weibo.com')&&/^\/v\d+\/ad\/realtime\/?$/.test(path))return {type:'splash',path};
  if(host==='sdkapp.uve.weibo.com'&&/^\/interface\/sdk\/sdkad\.php\/?$/.test(path))return {type:'splash',path};
  if(host==='wbapp.uve.weibo.com'&&/^\/(?:wbapplua\/wbpullad\.lua|preload\/get_ad)\/?$/.test(path))return {type:'splash',path};
  if(!WEB_API_HOSTS.has(host)||!path.startsWith('/2/'))return null;
  if(GENERIC.test(path))return genericRoute(path,query);
  const route=ROUTES.find(([,re])=>re.test(path.slice(2)));
  return route?{type:route[0],path}:null;
}

function clearSplash(x){
  if(!obj(x))return 0;
  let n=0;
  for(const k of ['ads','ad','ad_list','ads_list','ads_groups','bidding_ads','splash_ads','feed_ad_arr']){
    if(Array.isArray(x[k])&&x[k].length){x[k]=[];n++;}
  }
  if(obj(x.adMap)&&Object.keys(x.adMap).length){x.adMap={};n++;}
  for(const k of ['cacheAdInfo','realTimeAd'])if(Object.prototype.hasOwnProperty.call(x,k)&&x[k]!==null){x[k]=null;n++;}
  if(flagged(x.show_push_splash_ad)){x.show_push_splash_ad=false;n++;}
  if(flagged(x.display_ad)){x.display_ad=0;n++;}
  if(typeof x.background_delay_display_time==='number'&&x.background_delay_display_time<31536000){x.background_delay_display_time=31536000;n++;}
  return n;
}

function cleanSplash(root){
  let n=0;
  for(const x of [root,root.data,root.data?.data,root.cached_ad,root.data?.cached_ad,root.data?.splash,root.data?.splash_ad])n+=clearSplash(x);
  return n;
}

// The video entrance has its own display flag. Leave shared unread counts alone.
function hideVideoReminder(root){
  let changed=0;
  for(const data of [root,root.data]){
    if(!obj(data)||!flagged(data.exist_remind))continue;
    data.exist_remind=false;
    changed++;
  }
  return changed;
}

function hasAdParams(data){
  return obj(data)&&Object.prototype.hasOwnProperty.call(data,'ad_params')&&validMarker(data.ad_params);
}

function withoutEntries(owner,key,shouldRemove){
  const entries=owner[key];
  if(!Array.isArray(entries))return 0;
  const kept=entries.filter(entry=>!shouldRemove(entry));
  if(kept.length===entries.length)return 0;
  owner[key]=kept;
  return entries.length-kept.length;
}

function cleanVideoPanels(root,includeStorySegments){
  let changed=0;
  const isAd=entry=>isClearlyAd(entry,'detail')||adCandidates(entry).some(hasAdParams);
  for(const data of [root,root.data]){
    if(!obj(data))continue;
    if(includeStorySegments)changed+=withoutEntries(data,'segments',isAd);
    for(const key of ['expandable_view','expandable_views']){
      if(Array.isArray(data[key]))changed+=withoutEntries(data,key,isAd);
      else if(isAd(data[key])){
        delete data[key];
        changed++;
      }
    }
  }
  return changed;
}

function cleanPhotoAds(root){
  let changed=0;
  for(const data of [root,root.data,root.photo,root.data?.photo]){
    if(!hasAdParams(data))continue;
    delete data.ad_params;
    changed++;
  }
  return changed;
}

function cleanHomeTabs(root){
  let changed=0;
  for(const data of [root,root.data]){
    if(obj(data))changed+=withoutEntries(data,'pageDatas',tab=>tab?.pageDataType==='homeExtend');
  }
  return changed;
}

function cleanMessages(root){
  let n=0;
  for(const x of [root,root.data]){
    if(!obj(x)||!Array.isArray(x.messages))continue;
    const next=x.messages.filter(m=>!validMarker(m?.msg_card?.ad_tag));
    n+=x.messages.length-next.length;
    if(next.length!==x.messages.length)x.messages=next;
  }
  return n;
}

function filterHotRows(owner,key){
  if(!Array.isArray(owner?.[key]))return 0;
  const rows=owner[key];
  const kept=rows.filter(row=>!isClearlyAd(row,'hotOnly')&&!adCandidates(row).some(part=>
    matchesMarker(part.itemid,HOT_AD_POSITION)||matchesMarker(part.itemId,HOT_AD_POSITION)||
    matchesMarker(part.actionlog?.ext,HOT_AD_POSITION)));
  if(kept.length!==rows.length)owner[key]=kept;
  return rows.length-kept.length;
}

function cleanHotCard(card){
  let changed=0;
  for(const part of [card,card?.data]){
    if(!obj(part))continue;
    if(part.itemId==='hotword'||part.itemid==='hotword')changed+=filterHotRows(part,'items');
    if(part.card_type===17||part.card_type==='17'){
      changed+=filterHotRows(part,'group');
      changed+=filterHotRows(part,'card_group');
    }else if((part.card_type===235||part.card_type==='235')&&Array.isArray(part.channel_list)){
      for(const channel of part.channel_list)changed+=filterHotRows(channel,'group');
    }
  }
  return changed;
}

function cleanHotPage(root){
  let changed=0;
  for(const owner of [root,root.data]){
    for(const key of ['items','cards']){
      if(!Array.isArray(owner?.[key]))continue;
      for(const card of owner[key])changed+=cleanHotCard(card);
    }
  }
  return changed;
}

function cleanDetailAdFields(node){
  let changed=0;
  if(obj(node.extend_info)&&Object.prototype.hasOwnProperty.call(node.extend_info,'ad_semantic_brand')){
    delete node.extend_info.ad_semantic_brand;
    changed++;
  }
  const buttonImage=node.trend?.extra_struct?.extBtnInfo?.btn_picurl;
  if(typeof buttonImage==='string'&&/(?:^|\/)timeline_icon_ad_delete(?:[_.?@-]|$)/.test(buttonImage)){
    delete node.trend;
    changed++;
  }
  return changed;
}

function cleanFeed(root,mode,path){
  const preserveFollowed=mode==='feed'&&HOME_TIMELINE_PATH.test(path);
  const profileFeed=mode==='profileFeed';
  const canDropAdShell=STRONG_FEED_MODES.has(mode);
  const cleanDetail=mode==='detail'||(mode==='comments'&&/^\/2\/statuses\/container_detail_mix\/?$/.test(path));
  const listKeys=profileFeed?PROFILE_FEED_LISTS:LIST_KEYS;
  const nestKeys=profileFeed?PROFILE_FEED_WRAPPERS:NEST_KEYS;
  let changes=0,visited=0;
  function protectedPost(x){return preserveFollowed&&isFollowedAuthorPost(x);}
  function walk(node,depth){
    if(!obj(node)||depth>8||visited>=9000||protectedPost(node))return;
    visited++;
    if(mode==='search'||mode==='discovery')changes+=cleanHotCard(node);
    if(cleanDetail)changes+=cleanDetailAdFields(node);
    for(const [key,value] of Object.entries(node)){
      if(Array.isArray(value)&&listKeys.has(key)){
        const kept=[];
        for(const item of value){
          if(protectedPost(item)){kept.push(item);continue;}
          // Walk containers even with one child; never remove by parent marker alone.
          const post=profileFeed?actualPost(item):null;
          const container=profileFeed
            ? !post&&[item,item?.data,item?.card,item?.card?.data].some(part=>
              obj(part)&&PROFILE_FEED_LIST_KEYS.some(listKey=>Array.isArray(part[listKey])))
            : isCardContainer(item);
          if(!container&&isClearlyAd(item,mode)){changes++;continue;}
          const originalGroup=container&&canDropAdShell?onlyCardGroup(item):null;
          if(obj(item)&&!post)walk(item,depth+1);
          if(originalGroup&&originalGroup.card_group.length===0){changes++;continue;}
          kept.push(item);
        }
        if(kept.length!==value.length)node[key]=kept;
      }else if(obj(value)&&nestKeys.has(key))walk(value,depth+1);
    }
  }
  walk(root,0);
  if(AD_LIST_MODES.has(mode)){
    for(const x of [root,root.data]){
      if(!obj(x)||protectedPost(x))continue;
      for(const k of AD_LIST_KEYS){
        if(!Array.isArray(x[k])||!x[k].length)continue;
        const kept=preserveFollowed?x[k].filter(protectedPost):[];
        if(kept.length!==x[k].length){changes++;x[k]=kept;}
      }
    }
  }
  return changes;
}

export default async function handle(ctx){
  const rawUrl=ctx?.request?.url;
  if(typeof rawUrl!=='string'||!ctx?.response)return;
  const route=readRoute(rawUrl);
  if(!route)return;
  const method=typeof ctx.request.method==='string'?ctx.request.method.toUpperCase():'';
  if(method!=='GET'&&method!=='POST')return;
  if(typeof ctx.response.status==='number'&&(ctx.response.status<200||ctx.response.status>=300))return;
  const contentType=ctx.response.headers?.get?.('content-type')?.split(';',1)[0].trim();
  if(contentType&&BINARY_CONTENT_TYPE.test(contentType))return;
  let raw;
  try{raw=await ctx.response.text();}catch(_){return;}
  if(typeof raw!=='string'||!raw.trim())return;
  try{
    const suffix=/sdkad\.php\/?$/.test(route.path)&&/}\s*OK\s*$/.test(raw)?'OK':'';
    const jsonText=suffix?raw.slice(0,raw.lastIndexOf('OK')).trimEnd():raw;
    const root=JSON.parse(jsonText);
    if(!obj(root)||root.ok===0||root.ok==='0'||root.success===false||root.error||root.error_code)return {body:raw};
    let n;
    switch(route.type){
      case 'splash': n=cleanSplash(root); break;
      case 'messages': n=cleanMessages(root); break;
      case 'videoReminder': n=hideVideoReminder(root); break;
      case 'video':
        n=cleanVideoPanels(root,false)+cleanFeed(root,route.type,route.path);
        break;
      case 'videoPanels':
        n=cleanVideoPanels(root,/^\/2\/stories\/video_stream\/?$/.test(route.path));
        break;
      case 'photo': n=cleanPhotoAds(root); break;
      case 'homeTabs': n=cleanHomeTabs(root); break;
      case 'hotOnly': n=cleanHotPage(root); break;
      default: n=cleanFeed(root,route.type,route.path);
    }
    if(!n)return {body:raw};
    if(DEBUG)console.log('[Weibo Safe V1.2.9] '+route.type+' changes='+n);
    return {body:JSON.stringify(root)+suffix};
  }catch(_){return {body:raw};}
}
