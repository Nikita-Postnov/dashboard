package ru.npcore.widget;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.PersistableBundle;
import java.util.concurrent.atomic.AtomicBoolean;

public final class SyncJob extends JobService {
    private final java.util.concurrent.ConcurrentHashMap<Integer, AtomicBoolean> stopped = new java.util.concurrent.ConcurrentHashMap<>();
    static void schedule(Context context) {
        if (Widget.ids(context).length == 0) return;
        JobScheduler scheduler = (JobScheduler)context.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (scheduler.getPendingJob(1) == null) scheduler.schedule(new JobInfo.Builder(1, new ComponentName(context, SyncJob.class))
                .setPeriodic(15 * 60 * 1000L).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true).build());
    }
    static void cancel(Context context) { ((JobScheduler)context.getSystemService(Context.JOB_SCHEDULER_SERVICE)).cancel(1); }
    static void now(Context context, int id, Intent action) {
        PersistableBundle extras = new PersistableBundle(); extras.putInt("widget", id);
        if (action != null) {
            extras.putString("action", action.getAction()); extras.putString("generation", action.getStringExtra("generation"));
            extras.putLong("item", action.getLongExtra("item", 0)); extras.putInt("version", action.getIntExtra("version", 0));
            extras.putBoolean("done", action.getBooleanExtra("done", false));
        }
        int jobId = action != null && Widget.MARK.equals(action.getAction())
                ? 100000 + new java.security.SecureRandom().nextInt(1000000000) : 100 + id;
        ((JobScheduler)context.getSystemService(Context.JOB_SCHEDULER_SERVICE)).schedule(
                new JobInfo.Builder(jobId, new ComponentName(context, SyncJob.class)).setMinimumLatency(0)
                        .setOverrideDeadline(0).setExtras(extras).build());
    }
    @Override public boolean onStartJob(JobParameters parameters) {
        AtomicBoolean running = new AtomicBoolean(false); stopped.put(parameters.getJobId(), running);
        Sync.EXECUTOR.execute(() -> {
            PersistableBundle extras = parameters.getExtras();
            if (extras.containsKey("widget")) {
                int id = extras.getInt("widget"); Intent action = null;
                if (extras.containsKey("action")) action = new Intent(extras.getString("action"))
                        .putExtra("generation", extras.getString("generation")).putExtra("item", extras.getLong("item"))
                        .putExtra("version", extras.getInt("version")).putExtra("done", extras.getBoolean("done"));
                boolean exists = false; for (int value : Widget.ids(this)) if (value == id) exists = true;
                if (exists && !running.get()) Sync.refresh(this, id, action);
            } else for (int id : Widget.ids(this)) { if (running.get()) return; Sync.refresh(this, id, null); }
            stopped.remove(parameters.getJobId(), running);
            if (!running.get()) jobFinished(parameters, false);
        }); return true;
    }
    @Override public boolean onStopJob(JobParameters parameters) {
        AtomicBoolean running = stopped.remove(parameters.getJobId()); if (running != null) running.set(true);
        return parameters.getJobId() == 1;
    }
}
