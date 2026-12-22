package com.githublite.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * 开机自启：把 GitHub 通知的后台轮询重新挂上。
 *
 * 重启手机后 AlarmManager 里的排程全没了 —— 不补这一下，从重启到下次
 * 打开 App 之间那段时间的通知就没人问了。这里在开机完成（以及覆盖安装）
 * 时把轮询重新排一次。
 *
 * 说明几点 ——
 *   · 只注册 BOOT_COMPLETED / MY_PACKAGE_REPLACED，不监听乱七八糟的系统事件，
 *     尽量减少被系统判定为「后台耗电」的机会；
 *   · 部分国产 ROM（MIUI / EMUI / ColorOS 等）对自启动管得严，
 *     光有广播还不够，用户需要在系统设置里再允许一次。
 *
 *   原来这里还负责把「通知栏动态码」（两步验证器）拉回来，那个模块已按
 *   用户要求整块删除，相关代码一并去掉。
 */
public class BootReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
                && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            return;   // 升级覆盖安装后也恢复一次，逻辑同上
        }
        /* 重启后把通知轮询挂回去。开机广播里任何异常都不能往外抛，
           否则会被系统记一笔。 */
        try {
            NotifWatchReceiver.schedule(context);
        } catch (Throwable ignored) { }
    }
}
