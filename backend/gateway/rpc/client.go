package rpc

import (
	"time"

	"chatbot/backend/gateway/config"
	"chatbot/backend/kitex_gen/im/imservice"
	"chatbot/backend/pkg/boot"
)

func New(c config.Config) (imservice.Client, error) {
	opts, err := boot.KitexClientOptionsFrom(boot.KitexClientSpec{
		ConsulAddr: c.Registry.Address, ConsulEnable: c.Registry.DiscoveryEnabled(c.RPC), DirectAddr: c.RPC.Addr,
		DisableFailureRetry: c.RPC.DisableFailureRetry,
		RPCTimeout:          time.Duration(c.RPC.TimeoutMS) * time.Millisecond,
		ConnectTimeout:      time.Duration(c.RPC.ConnectTimeoutMS) * time.Millisecond,
	})
	if err != nil {
		return nil, err
	}
	return imservice.NewClient(c.RPC.Name, opts...)
}
