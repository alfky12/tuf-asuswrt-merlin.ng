/*
	hour_monitor.c for do something at hours
*/

#include <rc.h>
#include <time.h>
#include <sys/time.h>
#include <signal.h>
#ifdef RTCONFIG_BWDPI
#include <bwdpi_common.h>
#endif

// define function bit, you can define more functions as below
#define TRAFFIC_LIMITER         0x01
#define TRAFFIC_ANALYZER        0x02

#define MON_30_PERIOD           30    /* second */
/* No need to save right after the daemon starts: bwdpi_db_10 already saves in the first
 * minutes, so wait longer for the first wake-up to avoid running TrafficAnalyzer at the same time.
 * Only the first wake-up is delayed, the following ones go back to the top of each hour. */
#define MON_START_DELAY         90    /* second */
#define MON_120_PERIOD          120   /* second */
#define MON_3600_PERIOD         3600  /* second */
static int debug = 0;
static int value = 0;
static int hm_alarm_status = 0;
static struct itimerval itv;

static void alarmtimer(unsigned long sec, unsigned long usec)
{
	itv.it_value.tv_sec = sec;
	itv.it_value.tv_usec = usec;
	itv.it_interval = itv.it_value;
	setitimer(ITIMER_REAL, &itv, NULL);
}

/*
 * Forks TrafficAnalyzer twice and waits for each, up to BWDPI_SQL_EVAL_TIMEOUT secs,
 * so it can block for about 2 * BWDPI_SQL_EVAL_TIMEOUT secs.
 * Call it from a main loop or rc_service only, never from a signal handler.
 */
void hm_traffic_analyzer_save()
{
	char *analyzer_exe_argv[] = {"TrafficAnalyzer", "-e", NULL};
	char *analyzer_size_argv[] = {"TrafficAnalyzer", "-d", BWDPI_ANA_DB_SIZE, NULL};

	_eval(analyzer_size_argv, NULL, BWDPI_SQL_EVAL_TIMEOUT, NULL);

	if (!f_exists(DEVNODE) || !f_exists("/dev/idpfw")) {
		_dprintf("%s : dpi engine doesn't exist, not to save any database\n", __FUNCTION__);
		logmessage("hour monitor", "dpi engine doesn't exist");
		return;
	}

	_eval(analyzer_exe_argv, NULL, BWDPI_SQL_EVAL_TIMEOUT, NULL);
	//logmessage("hour monitor", "store traffic analyzer data"); // DEBUG
}

void hm_traffic_limiter_save()
{
	if (nvram_get_int("hour_monitor_debug"))
		debug = 1;
	else
		debug = 0;

	if (debug) dbg("%s : traffic_limiter is saving ... \n", __FUNCTION__);

	eval("traffic_limiter", "-w");
}

int hour_monitor_function_check()
{
	debug = nvram_get_int("hour_monitor_debug");

	// intial global variable
	value = 0;

	// traffic limiter
	if (nvram_get_int("tl_enable"))
		value |= TRAFFIC_LIMITER;

	// traffic analyzer
	if (nvram_get_int("bwdpi_db_enable"))
		value |= TRAFFIC_ANALYZER;

	if (debug)
	{
		logmessage("hour monitor", "value = %d(0x%x)", value, value);
	}

	return value;
}

static void hour_monitor_call_fucntion()
{
	// check function enable or not
	if (!hour_monitor_function_check())
		return;

	if ((value & TRAFFIC_LIMITER) != 0)
		hm_traffic_limiter_save();

	if ((value & TRAFFIC_ANALYZER) != 0)
		hm_traffic_analyzer_save();
}

static void hour_monitor_save_database()
{
	/* use for save database only */

	// check function enable or not
	if (!hour_monitor_function_check())
		return;

	if ((value & TRAFFIC_LIMITER) != 0)
		hm_traffic_limiter_save();

	if ((value & TRAFFIC_ANALYZER) != 0)
		hm_traffic_analyzer_save();
}

/* set by the signal handler, consumed by the main loop */
static volatile sig_atomic_t got_alrm = 0;
static volatile sig_atomic_t got_term = 0;

/* the handler only sets flags, the work runs in the main loop */
static void catch_sig(int sig)
{
	if (sig == SIGALRM)
	{
		got_alrm = 1;
	}
	else if (sig == SIGTERM)
	{
		got_term = 1;
	}
}

static void exit_daemon(void)
{
	alarmtimer(0, 0);
	hour_monitor_save_database(); /* use for save database only */
	remove("/var/run/hour_monitor.pid");
	exit(0);
}

int diff_timer()
{
	int diff_sec = MON_30_PERIOD;
	if (nvram_get_int("ntp_ready"))
	{
		struct tm local;
		time_t now;

		hm_alarm_status = 1;

		time(&now);
		localtime_r(&now, &local);
		if (debug) dbg("%s: %d-%d-%d, %d:%d:%d\n", __FUNCTION__,
			local.tm_year+1900, local.tm_mon+1, local.tm_mday, local.tm_hour, local.tm_min, local.tm_sec);
		if (debug) logmessage("hour_monitor", "%d-%d-%d, %d:%d:%d\n", 
			local.tm_year+1900, local.tm_mon+1, local.tm_mday, local.tm_hour, local.tm_min, local.tm_sec);

		/* every hour */
		if ((local.tm_min != 0) || (local.tm_sec != 0)) {
			diff_sec = 3600 - (local.tm_min * 60 + local.tm_sec);

			// delay 15 sec to wait for DST NTP sync done
			if (strstr(nvram_safe_get("time_zone_x"), "DST")) diff_sec += 15;
		}
		else {
			diff_sec = MON_3600_PERIOD;
		}
	}
	else
	{
		if (debug) _dprintf("%s: ntp is not syn ... \n", __FUNCTION__);
		hm_alarm_status = 0;
		diff_sec = MON_120_PERIOD;
	}

	if (debug) {
		_dprintf("%s: diff_sec=%d\n", __FUNCTION__, diff_sec);
		logmessage("hour monitor", "diff_sec=%d", diff_sec);
	}

	return diff_sec;
}

static void hour_monitor_work(void)
{
	int timer_val = diff_timer();

	if (hm_alarm_status == 1) {
		hour_monitor_call_fucntion();
	}
	else if (hm_alarm_status == 0) {
		logmessage("hour monitor", "ntp sync fail, will retry after %d sec", timer_val);
	}

	alarmtimer(timer_val, 0);
	TstampToNvram("tstamp_hour_monitor");
}

int hour_monitor_main(int argc, char **argv)
{
	FILE *fp;
	struct sigaction sa;
	sigset_t sigs_to_catch, wait_mask;

	debug = nvram_get_int("hour_monitor_debug");

	/* starting message */
	if (debug) _dprintf("%s: daemong is starting ... \n", __FUNCTION__);
	logmessage("hour monitor", "daemon is starting");

	/* check need to enable monitor fucntion or not */
	if (!hour_monitor_function_check()) {
		if (debug) _dprintf("%s: terminate ... \n", __FUNCTION__);
		logmessage("hour monitor", "daemon terminates");
		exit(0);
	}

	/* write pid */
	if ((fp = fopen("/var/run/hour_monitor.pid", "w")) != NULL)
	{
		fprintf(fp, "%d", getpid());
		fclose(fp);
	}

	/* set the signal handler */
	sigemptyset(&sigs_to_catch);
	sigaddset(&sigs_to_catch, SIGTERM);
	sigaddset(&sigs_to_catch, SIGALRM);
	sigprocmask(SIG_UNBLOCK, &sigs_to_catch, NULL);
	sigprocmask(SIG_SETMASK, NULL, &wait_mask); /* mask used while sleeping in sigsuspend() */

	memset(&sa, 0, sizeof(sa));
	sa.sa_handler = catch_sig;
	sa.sa_flags = SA_RESTART; /* _eval() waits with waitpid(), without this a signal makes it return early */
	sigemptyset(&sa.sa_mask);
	sigaction(SIGTERM, &sa, NULL);
	sigaction(SIGALRM, &sa, NULL);

	if (debug) {
		_dprintf("%s: ntp_ready=%d, DST=%s\n", __FUNCTION__, nvram_get_int("ntp_ready"), nvram_safe_get("time_zone_x"));
		logmessage("hour monitor", "ntp_ready=%d, DST=%s", nvram_get_int("ntp_ready"), nvram_safe_get("time_zone_x"));
	}

	// the first wake-up, no need to save right after starting
	alarmtimer(MON_START_DELAY, 0);

	while (1)
	{
		/* Block while checking the flags, so a signal cannot arrive between the check
		 * and going to sleep; sigsuspend() unblocks them atomically. The work runs
		 * unblocked, otherwise the processes it starts would inherit a blocked SIGTERM. */
		sigprocmask(SIG_BLOCK, &sigs_to_catch, NULL);
		while (!got_alrm && !got_term)
		{
			sigsuspend(&wait_mask);
		}
		got_alrm = 0;
		sigprocmask(SIG_UNBLOCK, &sigs_to_catch, NULL);

		if (got_term)
		{
			exit_daemon();
		}

		hour_monitor_work();
	}

	return 0;
}
