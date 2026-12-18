import { useEffect, useState } from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Input,
  Label,
  Select,
} from '@fluentui/react-components';
import {
  CheckmarkCircle20Filled,
  PlugConnected20Regular,
  Warning20Filled,
} from '@fluentui/react-icons';
import { api } from '../lib/api';
import type { GateRecord, GateStatus, LaneDirection } from '../../shared/types';

interface AddGateModalProps {
  open: boolean;
  initialGate?: GateRecord | null;
  onClose: () => void;
  onSaved: (gate: GateRecord) => void;
}

export function AddGateModal({ open, initialGate, onClose, onSaved }: AddGateModalProps) {
  const [code, setCode] = useState('GATE 01');
  const [name, setName] = useState('MAIN ENTRY');
  const [laneDirection, setLaneDirection] = useState<LaneDirection>('IN');
  const [status, setStatus] = useState<GateStatus>('ONLINE');
  const [rtspUrl, setRtspUrl] = useState('rtsp://192.168.1.100:554/stream1');
  const [webrtcUrl, setWebrtcUrl] = useState('http://localhost:8889/gate-1/whep');
  const [modbusHost, setModbusHost] = useState('192.168.1.200');
  const [modbusPort, setModbusPort] = useState('502');
  const [modbusUnitId, setModbusUnitId] = useState('1');
  const [openCoil, setOpenCoil] = useState('0');
  const [closeCoil, setCloseCoil] = useState('1');
  const [sensorRegister, setSensorRegister] = useState('100');
  const [saving, setSaving] = useState(false);
  const [testingModbus, setTestingModbus] = useState(false);
  const [modbusResult, setModbusResult] = useState<{
    reachable: boolean;
    message: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialGate) {
      setCode(initialGate.code);
      setName(initialGate.name);
      setLaneDirection(initialGate.laneDirection);
      setStatus(initialGate.status);
      setRtspUrl(initialGate.rtspUrl);
      setWebrtcUrl(initialGate.webrtcUrl);
      setModbusHost(initialGate.modbusHost);
      setModbusPort(String(initialGate.modbusPort));
      setModbusUnitId(String(initialGate.modbusUnitId));
      setOpenCoil(String(initialGate.openCoil));
      setCloseCoil(String(initialGate.closeCoil));
      setSensorRegister(String(initialGate.sensorRegister));
    } else {
      setCode('GATE 01');
      setName('MAIN ENTRY');
      setLaneDirection('IN');
      setStatus('ONLINE');
      setRtspUrl('rtsp://');
      setWebrtcUrl('');
      setModbusHost('192.168.1.200');
      setModbusPort('502');
      setModbusUnitId('1');
      setOpenCoil('0');
      setCloseCoil('1');
      setSensorRegister('100');
    }
    setModbusResult(null);
    setError(null);
  }, [initialGate, open]);

  const handleTestModbus = async () => {
    setTestingModbus(true);
    setModbusResult(null);
    try {
      const res = await api.testModbusPreview({
        modbusHost,
        modbusPort: Number(modbusPort) || 502,
        modbusUnitId: Number(modbusUnitId) || 1,
        sensorRegister: Number(sensorRegister) || 100,
      });
      setModbusResult({ reachable: res.reachable, message: `${res.message} (${res.latencyMs}ms)` });
    } catch (err) {
      setModbusResult({
        reachable: false,
        message: err instanceof Error ? err.message : 'Modbus probe failed',
      });
    } finally {
      setTestingModbus(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const payload = {
        code,
        name,
        laneDirection,
        status,
        rtspUrl,
        webrtcUrl,
        modbusHost,
        modbusPort: Number(modbusPort) || 502,
        modbusUnitId: Number(modbusUnitId) || 1,
        openCoil: Number(openCoil) || 0,
        closeCoil: Number(closeCoil) || 1,
        sensorRegister: Number(sensorRegister) || 100,
      };
      const saved = initialGate
        ? await api.updateGate(initialGate.id, payload)
        : await api.createGate(payload);
      onSaved(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save gate');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(_, data) => !data.open && onClose()}>
      <DialogSurface className="!max-w-2xl !rounded-2xl !bg-white/95 !backdrop-blur-xl">
        <form onSubmit={handleSubmit}>
          <DialogBody>
            <DialogTitle className="!font-display">
              {initialGate ? `Configure ${initialGate.code}` : 'Add Barrier Gate Node'}
            </DialogTitle>
            <DialogContent className="space-y-4 pt-2">
              {error && (
                <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-800">
                  {error}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <Label required>Gate Code</Label>
                  <Input value={code} onChange={(_, d) => setCode(d.value)} required />
                </div>
                <div className="flex flex-col gap-1">
                  <Label required>Gate Name / Location</Label>
                  <Input value={name} onChange={(_, d) => setName(d.value)} required />
                </div>
                <div className="flex flex-col gap-1">
                  <Label>Lane Direction</Label>
                  <Select
                    value={laneDirection}
                    onChange={(_, d) => setLaneDirection(d.value as LaneDirection)}
                  >
                    <option value="IN">IN (Entry)</option>
                    <option value="OUT">OUT (Exit)</option>
                    <option value="BI-DIR">BI-DIR (Bidirectional)</option>
                  </Select>
                </div>
                <div className="flex flex-col gap-1">
                  <Label>Operational Status</Label>
                  <Select value={status} onChange={(_, d) => setStatus(d.value as GateStatus)}>
                    <option value="ONLINE">ONLINE</option>
                    <option value="MAINTENANCE">MAINTENANCE</option>
                    <option value="OFFLINE">OFFLINE</option>
                  </Select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <Label required>RTSP Stream URL (or HTTP video URL)</Label>
                  <Input
                    value={rtspUrl}
                    placeholder="rtsp://user:pass@camera-ip:554/stream1"
                    onChange={(_, d) => setRtspUrl(d.value)}
                    required
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <Label>WebRTC WHEP Endpoint (optional)</Label>
                  <Input
                    value={webrtcUrl}
                    placeholder="http://mediamtx-host:8889/gate-1/whep"
                    onChange={(_, d) => setWebrtcUrl(d.value)}
                  />
                </div>
              </div>

              <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display font-semibold text-xs text-slate-900">
                    Modbus TCP / RTU Controller Configuration
                  </span>
                  <Button
                    type="button"
                    size="small"
                    appearance="secondary"
                    icon={<PlugConnected20Regular />}
                    onClick={handleTestModbus}
                    disabled={testingModbus}
                  >
                    {testingModbus ? 'Testing...' : 'Test Modbus'}
                  </Button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  <div className="flex flex-col gap-1 col-span-2 sm:col-span-1">
                    <Label size="small">PLC Host / IP</Label>
                    <Input
                      size="small"
                      value={modbusHost}
                      onChange={(_, d) => setModbusHost(d.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <Label size="small">Port</Label>
                    <Input
                      size="small"
                      type="number"
                      value={modbusPort}
                      onChange={(_, d) => setModbusPort(d.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <Label size="small">Unit ID</Label>
                    <Input
                      size="small"
                      type="number"
                      value={modbusUnitId}
                      onChange={(_, d) => setModbusUnitId(d.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <Label size="small">Open Coil</Label>
                    <Input
                      size="small"
                      type="number"
                      value={openCoil}
                      onChange={(_, d) => setOpenCoil(d.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <Label size="small">Close Coil</Label>
                    <Input
                      size="small"
                      type="number"
                      value={closeCoil}
                      onChange={(_, d) => setCloseCoil(d.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <Label size="small">Sensor Reg</Label>
                    <Input
                      size="small"
                      type="number"
                      value={sensorRegister}
                      onChange={(_, d) => setSensorRegister(d.value)}
                    />
                  </div>
                </div>

                {modbusResult && (
                  <div
                    className={`flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs ${
                      modbusResult.reachable
                        ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                        : 'bg-amber-50 text-amber-900 border border-amber-200'
                    }`}
                  >
                    {modbusResult.reachable ? <CheckmarkCircle20Filled /> : <Warning20Filled />}
                    <span>{modbusResult.message}</span>
                  </div>
                )}
              </div>
            </DialogContent>

            <DialogActions>
              <Button appearance="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button appearance="primary" type="submit" disabled={saving}>
                {saving ? 'Saving...' : initialGate ? 'Save Configuration' : 'Create Gate'}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}
