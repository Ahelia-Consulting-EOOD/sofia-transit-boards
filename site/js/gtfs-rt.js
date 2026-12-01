// GTFS Realtime 2.0 FeedMessage encoder and decoder.
// Field numbers and enums follow gtfs-realtime.proto (https://gtfs.org/documentation/realtime/proto/).
// Decoded objects use the proto field names (snake_case); enums decode to their
// names, unknown enum values stay numbers. Fields this schema does not know
// (for example extensions or newer messages) are kept in `_unknown` as raw
// values and written back unchanged, so decode -> encode loses nothing.

import { Reader, Writer, VARINT, FIXED64, LEN, FIXED32, writeRawField } from './pb.js';

const R = true; // repeated

const ENUMS = {
  Incrementality: { FULL_DATASET: 0, DIFFERENTIAL: 1 },
  TripScheduleRelationship: {
    SCHEDULED: 0, ADDED: 1, UNSCHEDULED: 2, CANCELED: 3, REPLACEMENT: 5, DUPLICATED: 6, DELETED: 7, NEW: 8,
  },
  StopScheduleRelationship: { SCHEDULED: 0, SKIPPED: 1, NO_DATA: 2, UNSCHEDULED: 3 },
  VehicleStopStatus: { INCOMING_AT: 0, STOPPED_AT: 1, IN_TRANSIT_TO: 2 },
  CongestionLevel: {
    UNKNOWN_CONGESTION_LEVEL: 0, RUNNING_SMOOTHLY: 1, STOP_AND_GO: 2, CONGESTION: 3, SEVERE_CONGESTION: 4,
  },
  OccupancyStatus: {
    EMPTY: 0, MANY_SEATS_AVAILABLE: 1, FEW_SEATS_AVAILABLE: 2, STANDING_ROOM_ONLY: 3,
    CRUSHED_STANDING_ROOM_ONLY: 4, FULL: 5, NOT_ACCEPTING_PASSENGERS: 6, NO_DATA_AVAILABLE: 7, NOT_BOARDABLE: 8,
  },
  WheelchairAccessible: { NO_VALUE: 0, UNKNOWN: 1, WHEELCHAIR_ACCESSIBLE: 2, WHEELCHAIR_INACCESSIBLE: 3 },
  Cause: {
    UNKNOWN_CAUSE: 1, OTHER_CAUSE: 2, TECHNICAL_PROBLEM: 3, STRIKE: 4, DEMONSTRATION: 5, ACCIDENT: 6,
    HOLIDAY: 7, WEATHER: 8, MAINTENANCE: 9, CONSTRUCTION: 10, POLICE_ACTIVITY: 11, MEDICAL_EMERGENCY: 12,
  },
  Effect: {
    NO_SERVICE: 1, REDUCED_SERVICE: 2, SIGNIFICANT_DELAYS: 3, DETOUR: 4, ADDITIONAL_SERVICE: 5,
    MODIFIED_SERVICE: 6, OTHER_EFFECT: 7, UNKNOWN_EFFECT: 8, STOP_MOVED: 9, NO_EFFECT: 10, ACCESSIBILITY_ISSUE: 11,
  },
  SeverityLevel: { UNKNOWN_SEVERITY: 1, INFO: 2, WARNING: 3, SEVERE: 4 },
};

const ENUM_NAMES = {};
for (const [e, m] of Object.entries(ENUMS)) {
  ENUM_NAMES[e] = Object.fromEntries(Object.entries(m).map(([k, v]) => [v, k]));
}

// message -> { fieldNumber: [name, type, repeated?] }; type is a scalar name,
// 'enum:<Name>' or another message name.
const MESSAGES = {
  FeedMessage: { 1: ['header', 'FeedHeader'], 2: ['entity', 'FeedEntity', R] },
  FeedHeader: {
    1: ['gtfs_realtime_version', 'string'], 2: ['incrementality', 'enum:Incrementality'],
    3: ['timestamp', 'uint64'], 4: ['feed_version', 'string'],
  },
  FeedEntity: {
    1: ['id', 'string'], 2: ['is_deleted', 'bool'], 3: ['trip_update', 'TripUpdate'],
    4: ['vehicle', 'VehiclePosition'], 5: ['alert', 'Alert'],
  },
  TripUpdate: {
    1: ['trip', 'TripDescriptor'], 2: ['stop_time_update', 'StopTimeUpdate', R],
    3: ['vehicle', 'VehicleDescriptor'], 4: ['timestamp', 'uint64'], 5: ['delay', 'int32'],
    6: ['trip_properties', 'TripProperties'],
  },
  StopTimeEvent: {
    1: ['delay', 'int32'], 2: ['time', 'int64'], 3: ['uncertainty', 'int32'], 4: ['scheduled_time', 'int64'],
  },
  StopTimeUpdate: {
    1: ['stop_sequence', 'uint32'], 2: ['arrival', 'StopTimeEvent'], 3: ['departure', 'StopTimeEvent'],
    4: ['stop_id', 'string'], 5: ['schedule_relationship', 'enum:StopScheduleRelationship'],
    6: ['stop_time_properties', 'StopTimeProperties'], 7: ['departure_occupancy_status', 'enum:OccupancyStatus'],
  },
  StopTimeProperties: { 1: ['assigned_stop_id', 'string'] },
  TripProperties: {
    1: ['trip_id', 'string'], 2: ['start_date', 'string'], 3: ['start_time', 'string'],
    4: ['shape_id', 'string'], 5: ['trip_headsign', 'string'], 6: ['trip_short_name', 'string'],
  },
  VehiclePosition: {
    1: ['trip', 'TripDescriptor'], 2: ['position', 'Position'], 3: ['current_stop_sequence', 'uint32'],
    4: ['current_status', 'enum:VehicleStopStatus'], 5: ['timestamp', 'uint64'],
    6: ['congestion_level', 'enum:CongestionLevel'], 7: ['stop_id', 'string'], 8: ['vehicle', 'VehicleDescriptor'],
    9: ['occupancy_status', 'enum:OccupancyStatus'], 10: ['occupancy_percentage', 'uint32'],
  },
  Position: {
    1: ['latitude', 'float'], 2: ['longitude', 'float'], 3: ['bearing', 'float'],
    4: ['odometer', 'double'], 5: ['speed', 'float'],
  },
  Alert: {
    1: ['active_period', 'TimeRange', R], 5: ['informed_entity', 'EntitySelector', R],
    6: ['cause', 'enum:Cause'], 7: ['effect', 'enum:Effect'], 8: ['url', 'TranslatedString'],
    10: ['header_text', 'TranslatedString'], 11: ['description_text', 'TranslatedString'],
    12: ['tts_header_text', 'TranslatedString'], 13: ['tts_description_text', 'TranslatedString'],
    14: ['severity_level', 'enum:SeverityLevel'], 16: ['image_alternative_text', 'TranslatedString'],
    17: ['cause_detail', 'TranslatedString'], 18: ['effect_detail', 'TranslatedString'],
  },
  TimeRange: { 1: ['start', 'uint64'], 2: ['end', 'uint64'] },
  EntitySelector: {
    1: ['agency_id', 'string'], 2: ['route_id', 'string'], 3: ['route_type', 'int32'],
    4: ['trip', 'TripDescriptor'], 5: ['stop_id', 'string'], 6: ['direction_id', 'uint32'],
  },
  TranslatedString: { 1: ['translation', 'Translation', R] },
  Translation: { 1: ['text', 'string'], 2: ['language', 'string'] },
  TripDescriptor: {
    1: ['trip_id', 'string'], 2: ['start_time', 'string'], 3: ['start_date', 'string'],
    4: ['schedule_relationship', 'enum:TripScheduleRelationship'], 5: ['route_id', 'string'],
    6: ['direction_id', 'uint32'], 7: ['modified_trip', 'ModifiedTripSelector'],
  },
  ModifiedTripSelector: {
    1: ['modifications_id', 'string'], 2: ['affected_trip_id', 'string'],
    3: ['start_time', 'string'], 4: ['start_date', 'string'],
  },
  VehicleDescriptor: {
    1: ['id', 'string'], 2: ['label', 'string'], 3: ['license_plate', 'string'],
    4: ['wheelchair_accessible', 'enum:WheelchairAccessible'],
  },
};

const SCALAR_WIRE = {
  string: LEN, bytes: LEN, bool: VARINT, uint32: VARINT, int32: VARINT, uint64: VARINT, int64: VARINT,
  float: FIXED32, double: FIXED64,
};

// Field tables sorted by number, with a name -> number index, built once.
const TABLES = {};
for (const [msg, fields] of Object.entries(MESSAGES)) {
  const list = Object.entries(fields)
    .map(([n, [name, type, rep]]) => ({ num: +n, name, type, rep: !!rep }))
    .sort((a, b) => a.num - b.num);
  TABLES[msg] = { byNum: Object.fromEntries(list.map((f) => [f.num, f])), list };
}

function wireOf(type) {
  if (type.startsWith('enum:')) return VARINT;
  return SCALAR_WIRE[type] ?? LEN;
}

function readValue(r, type) {
  switch (type) {
    case 'string': return r.string();
    case 'bytes': return r.bytes().slice();
    case 'bool': return r.bool();
    case 'uint32': return r.uint32();
    case 'int32': return r.int32();
    case 'uint64': return r.uint64();
    case 'int64': return r.int64();
    case 'float': return r.float();
    case 'double': return r.double();
    default:
      if (type.startsWith('enum:')) {
        const v = r.int32();
        return ENUM_NAMES[type.slice(5)][v] ?? v;
      }
      return decodeMessage(r, type);
  }
}

function decodeMessage(parent, type) {
  const len = parent.uint32();
  const r = new Reader(parent.buf, parent.pos, parent.pos + len);
  parent.need(len);
  parent.pos += len;
  return readMessageBody(r, type);
}

function readMessageBody(r, type) {
  const table = TABLES[type];
  const obj = {};
  let t;
  while ((t = r.tag())) {
    const f = table.byNum[t.field];
    if (!f || t.wire !== wireOf(f.type)) {
      (obj._unknown ??= []).push({ field: t.field, wire: t.wire, value: r.rawValue(t.wire) });
      continue;
    }
    const v = readValue(r, f.type);
    if (f.rep) (obj[f.name] ??= []).push(v);
    else obj[f.name] = v;
  }
  return obj;
}

function writeValue(w, f, v) {
  const type = f.type;
  w.tag(f.num, wireOf(type));
  switch (type) {
    case 'string': w.string(String(v)); return;
    case 'bytes': w.bytes(v); return;
    case 'bool': w.varint(v ? 1 : 0); return;
    case 'uint32': case 'int32': case 'uint64': case 'int64': w.varint(v); return;
    case 'float': w.float(v); return;
    case 'double': w.double(v); return;
    default:
      if (type.startsWith('enum:')) {
        const n = typeof v === 'string' ? ENUMS[type.slice(5)][v] : v;
        if (n === undefined) throw new Error(`gtfs-rt: unknown ${type.slice(5)} value ${v}`);
        w.varint(n);
        return;
      }
      w.bytes(encodeMessage(v, type));
  }
}

function encodeMessage(obj, type) {
  const w = new Writer();
  writeMessageBody(w, obj, type);
  return w.finish();
}

function writeMessageBody(w, obj, type) {
  const table = TABLES[type];
  for (const f of table.list) {
    const v = obj[f.name];
    if (v === undefined || v === null) continue;
    if (f.rep) {
      if (!Array.isArray(v)) throw new Error(`gtfs-rt: ${type}.${f.name} must be an array`);
      for (const x of v) writeValue(w, f, x);
    } else {
      writeValue(w, f, v);
    }
  }
  if (obj._unknown) for (const u of obj._unknown) writeRawField(w, u.field, u.wire, u.value);
  for (const k of Object.keys(obj)) {
    if (k !== '_unknown' && !table.list.some((f) => f.name === k)) {
      throw new Error(`gtfs-rt: ${type} has no field ${k}`);
    }
  }
}

/** Encodes a FeedMessage object into protobuf bytes (Uint8Array). */
export function encodeFeed(obj) {
  const w = new Writer();
  writeMessageBody(w, obj, 'FeedMessage');
  return w.finish();
}

/** Decodes protobuf bytes (Uint8Array or ArrayBuffer) into a FeedMessage object. */
export function decodeFeed(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return readMessageBody(new Reader(b), 'FeedMessage');
}

/** Returns the text of a TranslatedString in `lang`, or the first translation. */
export function translated(ts, lang) {
  const list = ts?.translation ?? [];
  return (list.find((t) => t.language === lang) ?? list[0])?.text;
}

export { ENUMS, MESSAGES };
