import { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Loader2, Users, MapPin, Briefcase, Calendar, Coffee, Palmtree, CheckCircle2, Clock, User, ChevronRight } from 'lucide-react';
import { format } from 'date-fns';

interface MRSetup {
  id: string;
  mr_id: string;
  mr_name: string;
  mr_email: string;
  work_type: 'leave' | 'holiday' | 'on_field';
  working_with: string | null;
  selected_areas: string[];
  work_date: string;
  completedCalls: number;
  totalCalls: number;
}

interface AreaInfo {
  id: string;
  area_name: string;
}

interface CallDetail {
  id: string;
  doctor_id: string;
  doctor_name: string;
  doctor_specialty: string;
  doctor_area: string;
  created_at: string;
  has_order: boolean;
  has_sample: boolean;
}

const MRDailyWorkingDashboard = ({ asmId }: { asmId?: string } = {}) => {
  const [mrSetups, setMrSetups] = useState<MRSetup[]>([]);
  const [areas, setAreas] = useState<AreaInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedMR, setSelectedMR] = useState<MRSetup | null>(null);
  const [callDetails, setCallDetails] = useState<CallDetail[]>([]);
  const [loadingDetails, setLoadingDetails] = useState(false);

  const fetchTodaySetups = useCallback(async () => {
    setLoading(true);
    try {
      const today = format(new Date(), 'yyyy-MM-dd');

      // Fetch all areas for lookup
      const { data: areasData } = await supabase
        .from('areas')
        .select('id, area_name');
      
      setAreas(areasData || []);

      // Fetch MRs (ASMs only see their own team)
      let usersQuery = supabase.from('users').select('id, name, email, role').eq('role', 'mr');
      if (asmId) {
        const { data: links } = await supabase.from('mr_asm_assignments').select('mr_id').eq('asm_id', asmId);
        const ids = (links || []).map((l: any) => l.mr_id);
        if (!ids.length) { setMrSetups([]); return; }
        usersQuery = usersQuery.in('id', ids);
      }
      const { data: usersData, error: usersError } = await usersQuery;

      if (usersError) throw usersError;

      // Fetch today's setups
      const { data: setupsData, error: setupsError } = await supabase
        .from('daily_working_setup')
        .select('*')
        .eq('work_date', today);

      if (setupsError) throw setupsError;

      // Daily calls track completed visits even when no order was placed.
      const { data: dailyCallsData, error: callsError } = await supabase
        .from('daily_calls')
        .select('mr_id, target_id')
        .eq('date', today)
        .eq('target_type', 'doctor')
        .eq('status', 'complete');

      if (callsError) throw callsError;

      // Fetch all area_doctor_visits to know total doctors per area per MR
      const { data: areaDoctorVisitsData, error: advError } = await supabase
        .from('area_doctor_visits')
        .select('area_id, doctor_id, created_by');

      if (advError) console.warn('area doctor visits unavailable', advError);

      // Combine data
      const mrList = (usersData || []).map(user => {
        const setup = (setupsData || []).find(s => s.mr_id === user.id);
        const selectedAreas = (setup?.selected_areas as string[]) || [];
        
        // Count total doctors for this MR's selected areas
        const doctorsInSelectedAreas = (areaDoctorVisitsData || [])
          .filter(adv => adv.created_by === user.id && selectedAreas.includes(adv.area_id))
          .map(adv => adv.doctor_id);
        const uniqueDoctors = [...new Set(doctorsInSelectedAreas)];
        const totalCalls = uniqueDoctors.length;

        // Count only unique completed doctors from this MR's selected areas.
        const plannedDoctorIds = new Set(uniqueDoctors);
        const completedDoctorIds = new Set(
          (dailyCallsData || [])
            .filter(call => call.mr_id === user.id && plannedDoctorIds.has(call.target_id))
            .map(call => call.target_id)
        );
        const completedCalls = completedDoctorIds.size;

        return {
          id: setup?.id || user.id,
          mr_id: user.id,
          mr_name: user.name,
          mr_email: user.email,
          work_type: setup?.work_type || 'not_set',
          working_with: setup?.working_with || null,
          selected_areas: selectedAreas,
          work_date: today,
          completedCalls,
          totalCalls
        };
      });

      setMrSetups(mrList as MRSetup[]);
    } catch (error) {
      console.error('Error fetching MR setups:', error);
    } finally {
      setLoading(false);
    }
  }, [asmId]);

  useEffect(() => {
    void fetchTodaySetups();
  }, [fetchTodaySetups]);

  useEffect(() => {
    const channel = supabase
      .channel(`mr-daily-status-${asmId ?? 'admin'}-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'daily_calls' }, () => {
        void fetchTodaySetups();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'daily_working_setup' }, () => {
        void fetchTodaySetups();
      })
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [asmId, fetchTodaySetups]);

  const fetchCallDetails = async (mr: MRSetup) => {
    setLoadingDetails(true);
    setSelectedMR(mr);
    try {
      const today = format(new Date(), 'yyyy-MM-dd');

      // Use the call-status records, including completed visits without orders.
      const [{ data: callsData, error: callsError }, { data: areaVisits, error: areaError }] = await Promise.all([
        supabase
          .from('daily_calls')
          .select('id, target_id, created_at')
          .eq('mr_id', mr.mr_id)
          .eq('date', today)
          .eq('target_type', 'doctor')
          .eq('status', 'complete')
          .order('created_at', { ascending: true }),
        supabase
          .from('area_doctor_visits')
          .select('doctor_id, area_id')
          .eq('created_by', mr.mr_id)
          .in('area_id', mr.selected_areas),
      ]);

      if (callsError) throw callsError;
      if (areaError) throw areaError;

      const plannedDoctorIds = new Set((areaVisits || []).map(visit => visit.doctor_id));
      const visibleCalls = (callsData || []).filter(call => plannedDoctorIds.has(call.target_id));
      const doctorIds = [...new Set(visibleCalls.map(call => call.target_id))];

      const { data: dailyWorkingData, error: workingError } = await supabase
        .from('daily_working')
        .select('doctor_id, order_details, sample_details')
        .eq('mr_id', mr.mr_id)
        .eq('work_date', today);

      if (workingError) throw workingError;
      
      if (doctorIds.length > 0) {
        const { data: doctorsData, error: doctorError } = await supabase
          .from('doctors')
          .select('id, name, specialty, area')
          .in('id', doctorIds);

        if (doctorError) throw doctorError;

        const details: CallDetail[] = visibleCalls.map(call => {
          const doctor = (doctorsData || []).find(d => d.id === call.target_id);
          const workRecord = (dailyWorkingData || []).find(dw => dw.doctor_id === call.target_id);
          const orderDetails = workRecord?.order_details as any[] || [];
          const sampleDetails = workRecord?.sample_details as any[] || [];
          
          return {
            id: call.id,
            doctor_id: call.target_id,
            doctor_name: doctor?.name || 'Unknown Doctor',
            doctor_specialty: doctor?.specialty || '',
            doctor_area: doctor?.area || '',
            created_at: call.created_at,
            has_order: orderDetails.length > 0,
            has_sample: sampleDetails.length > 0
          };
        });

        setCallDetails(details);
      } else {
        setCallDetails([]);
      }
    } catch (error) {
      console.error('Error fetching call details:', error);
      setCallDetails([]);
    } finally {
      setLoadingDetails(false);
    }
  };

  const getAreaName = (areaId: string) => {
    return areas.find(a => a.id === areaId)?.area_name || 'Unknown Area';
  };

  const getWorkTypeIcon = (workType: string) => {
    switch (workType) {
      case 'on_field':
        return <Briefcase className="h-4 w-4" />;
      case 'leave':
        return <Coffee className="h-4 w-4" />;
      case 'holiday':
        return <Palmtree className="h-4 w-4" />;
      default:
        return <Calendar className="h-4 w-4" />;
    }
  };

  const getWorkTypeBadge = (workType: string) => {
    switch (workType) {
      case 'on_field':
        return <Badge className="bg-green-500/10 text-green-600 border-green-500/20">On Field</Badge>;
      case 'leave':
        return <Badge className="bg-orange-500/10 text-orange-600 border-orange-500/20">Leave</Badge>;
      case 'holiday':
        return <Badge className="bg-blue-500/10 text-blue-600 border-blue-500/20">Holiday</Badge>;
      default:
        return <Badge variant="secondary">Not Set</Badge>;
    }
  };

  const onFieldCount = mrSetups.filter(s => s.work_type === 'on_field').length;
  const leaveCount = mrSetups.filter(s => s.work_type === 'leave').length;
  const holidayCount = mrSetups.filter(s => s.work_type === 'holiday').length;
  const notSetCount = mrSetups.filter(s => !['on_field', 'leave', 'holiday'].includes(s.work_type)).length;

  if (loading) {
    return (
      <Card>
        <CardContent className="flex items-center justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </CardContent>
      </Card>
    );
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Users className="h-5 w-5 text-primary" />
            MR Daily Working Status - {format(new Date(), 'dd MMM yyyy')}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Summary Stats */}
          <div className="grid grid-cols-4 gap-3">
            <div className="p-3 bg-green-500/10 rounded-lg text-center">
              <p className="text-2xl font-bold text-green-600">{onFieldCount}</p>
              <p className="text-xs text-muted-foreground">On Field</p>
            </div>
            <div className="p-3 bg-orange-500/10 rounded-lg text-center">
              <p className="text-2xl font-bold text-orange-600">{leaveCount}</p>
              <p className="text-xs text-muted-foreground">On Leave</p>
            </div>
            <div className="p-3 bg-blue-500/10 rounded-lg text-center">
              <p className="text-2xl font-bold text-blue-600">{holidayCount}</p>
              <p className="text-xs text-muted-foreground">Holiday</p>
            </div>
            <div className="p-3 bg-muted rounded-lg text-center">
              <p className="text-2xl font-bold text-muted-foreground">{notSetCount}</p>
              <p className="text-xs text-muted-foreground">Not Set</p>
            </div>
          </div>

          {/* MR List */}
          <div className="space-y-2">
            {mrSetups.length === 0 ? (
              <p className="text-center text-muted-foreground py-8">No MRs found</p>
            ) : (
              mrSetups.map((mr) => {
                const progressPercentage = mr.totalCalls > 0 
                  ? Math.round((mr.completedCalls / mr.totalCalls) * 100) 
                  : 0;

                return (
                  <div
                    key={mr.mr_id}
                    className="p-4 bg-muted/50 rounded-lg space-y-3 cursor-pointer hover:bg-muted/70 transition-colors"
                    onClick={() => fetchCallDetails(mr)}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        {getWorkTypeIcon(mr.work_type)}
                        <div>
                          <p className="font-medium">{mr.mr_name}</p>
                          <p className="text-sm text-muted-foreground">{mr.mr_email}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        {mr.work_type === 'on_field' && mr.selected_areas.length > 0 && (
                          <div className="flex items-center gap-1 text-sm text-muted-foreground">
                            <MapPin className="h-3 w-3" />
                            <span>{mr.selected_areas.map(id => getAreaName(id)).join(', ')}</span>
                          </div>
                        )}
                        {mr.work_type === 'on_field' && mr.working_with && (
                          <Badge variant="outline" className="text-xs">
                            {mr.working_with === 'manager' ? 'With Manager' : 'Individual'}
                          </Badge>
                        )}
                        {getWorkTypeBadge(mr.work_type)}
                        <ChevronRight className="h-4 w-4 text-muted-foreground" />
                      </div>
                    </div>

                    {/* Call Completion Progress - Only show for on_field */}
                    {mr.work_type === 'on_field' && (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-sm">
                          <div className="flex items-center gap-1.5 text-muted-foreground">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>Call Progress</span>
                          </div>
                          <span className="font-medium">
                            {mr.completedCalls} / {mr.totalCalls} calls
                            {mr.totalCalls > 0 && (
                              <span className="text-muted-foreground ml-1">
                                ({progressPercentage}%)
                              </span>
                            )}
                          </span>
                        </div>
                        <Progress 
                          value={progressPercentage} 
                          className="h-2"
                        />
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </CardContent>
      </Card>

      {/* Call Details Dialog */}
      <Dialog open={!!selectedMR} onOpenChange={(open) => !open && setSelectedMR(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <User className="h-5 w-5 text-primary" />
              {selectedMR?.mr_name}'s Calls - {format(new Date(), 'dd MMM yyyy')}
            </DialogTitle>
          </DialogHeader>

          {loadingDetails ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
            </div>
          ) : (
            <div className="space-y-4">
              {/* MR Info Summary */}
              <div className="flex items-center justify-between p-3 bg-muted/50 rounded-lg">
                <div className="flex items-center gap-2">
                  {selectedMR && getWorkTypeBadge(selectedMR.work_type)}
                  {selectedMR?.work_type === 'on_field' && selectedMR?.selected_areas.length > 0 && (
                    <div className="flex items-center gap-1 text-sm text-muted-foreground">
                      <MapPin className="h-3 w-3" />
                      <span>{selectedMR.selected_areas.map(id => getAreaName(id)).join(', ')}</span>
                    </div>
                  )}
                </div>
                <div className="text-sm font-medium">
                  {selectedMR?.completedCalls} / {selectedMR?.totalCalls} calls completed
                </div>
              </div>

              {/* Call List */}
              <ScrollArea className="h-[400px]">
                {callDetails.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
                    <Clock className="h-8 w-8 mb-2" />
                    <p>No calls recorded yet</p>
                  </div>
                ) : (
                  <div className="space-y-2 pr-4">
                    {callDetails.map((call, index) => (
                      <div
                        key={call.id}
                        className="flex items-center justify-between p-3 bg-muted/30 rounded-lg border"
                      >
                        <div className="flex items-center gap-3">
                          <div className="flex items-center justify-center w-8 h-8 rounded-full bg-primary/10 text-primary font-medium text-sm">
                            {index + 1}
                          </div>
                          <div>
                            <p className="font-medium">{call.doctor_name}</p>
                            <p className="text-sm text-muted-foreground">
                              {call.doctor_specialty} • {call.doctor_area}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {call.has_order && (
                            <Badge variant="outline" className="text-xs bg-green-500/10 text-green-600 border-green-500/20">
                              Order
                            </Badge>
                          )}
                          {call.has_sample && (
                            <Badge variant="outline" className="text-xs bg-blue-500/10 text-blue-600 border-blue-500/20">
                              Sample
                            </Badge>
                          )}
                          <div className="flex items-center gap-1 text-xs text-muted-foreground">
                            <Clock className="h-3 w-3" />
                            <span>{format(new Date(call.created_at), 'hh:mm a')}</span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </ScrollArea>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
};

export default MRDailyWorkingDashboard;
